import fs from 'node:fs'
import path from 'node:path'
import https from 'node:https'
import { directions, endpoint, identity, requireValue, loadProfile, resolveProfile, digest } from './config.mjs'
import { tlsOptions, jsonRequest } from './transport.mjs'

function pinnedProfile(controller,slot,command) {
  const config = controller.config
  let entry
  if (command.profile) {
    requireValue(command.profile.profile_id === command.profile_id && digest(command.profile) === command.digest,
      'command profile digest mismatch')
    // Existing snapshots stay bound to their first resolved assets, including after restart.
    // Re-resolve to reject any drift in the deployment's versioned asset references.
    entry = resolveProfile(config,command.profile)
    const frozen = config.runtimeProfiles[command.digest]
    requireValue(!frozen || digest(frozen) === digest(entry), 'enrolled assets changed under profile reference')
  }
  const resolved = entry ? {...config,runtimeProfiles:{...config.runtimeProfiles,[command.digest]:entry}} : config
  const profile = loadProfile(resolved,command.profile_id,command.digest)
  requireValue(profile.direction === command.direction,'wrong direction')
  slot.stamps ??= {}
  const prior = slot.stamps[command.digest]
  requireValue(!prior || prior === profile.stamp, 'material changed under tested reference')
  slot.stamps[command.digest] = profile.stamp
  if (entry) {
    config.runtimeProfiles[command.digest] = entry
    controller.state.profiles[command.digest] = entry
  }
  return profile
}
function persist(file,state) {
  const tmp = file + '.next'
  const fd = fs.openSync(tmp,'w',0o600)
  try { fs.writeFileSync(fd,JSON.stringify(state)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  fs.renameSync(tmp,file)
  const parent = fs.openSync(path.dirname(file),'r')
  try { fs.fsyncSync(parent) } finally { fs.closeSync(parent) }
}
class JournalError extends Error {}
export class Controller {
  constructor(config,transport) {
    this.config = config
    this.transport = transport
    requireValue(path.isAbsolute(config.state_dir),'state directory must be absolute')
    fs.mkdirSync(config.state_dir,{mode:0o700,recursive:true})
    requireValue((fs.statSync(config.state_dir).mode & 0o077) === 0,'state directory must be private')
    this.file = path.join(config.state_dir,'journal.json')
    this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file,'utf8')) :
      {node:config.node_id,environment:config.environment,sequence:0,slots:{},receipts:{}}
    requireValue(this.state.node === config.node_id && this.state.environment === config.environment, 'journal owner differs')
    this.state.profiles ??= {}
    config.runtimeProfiles = structuredClone(this.state.profiles)
    for (const [direction, slot] of Object.entries(this.state.slots)) {
      if (slot.selected) {
        const s = slot.selected
        const frozen = this.state.profiles[s.digest]
        if (frozen) requireValue(digest(resolveProfile(config,frozen.profile)) === digest(frozen), 'installed asset inventory differs from confirmed selection')
        const profile = loadProfile(config,s.profile_id,s.digest)
        requireValue(profile.stamp === s.stamp,'installed material differs from confirmed selection')
        transport.install(profile,s.revision)
      }
      if (slot.intent && !Object.hasOwn(this.state.receipts,slot.intent)) {
        const actual = transport.observe(direction)
        this.receipt(slot.intent,'unknown',actual)
        this.save()
      }
    }
  }
  save() {
    try { persist(this.file,this.state) }
    catch (cause) { throw new JournalError('failed to persist node journal',{cause}) }
  }
  baseline(command) {
    const actual = this.transport.observe(command.direction)
    requireValue((actual?.revision ?? null) === command.expected_revision &&
      (actual?.profile.digest ?? null) === command.expected_digest,'actual baseline differs')
  }
  async execute(c) {
    const t = this.transport
    requireValue(typeof c.command_id === 'string' && /^[0-9a-f-]{36}$/.test(c.command_id) &&
      directions.includes(c.direction) && this.config.node_id === c.node_id && this.config.environment === c.environment &&
      Number.isSafeInteger(c.epoch) && c.epoch >= 0 && Number.isSafeInteger(c.revision) && c.revision > 0 &&
      ['check','prepare','activate','discard-prepared','reconcile'].includes(c.action), 'out of scope command')
    if(Object.hasOwn(this.state.receipts,c.command_id)) return this.state.receipts[c.command_id]
    const slot = this.state.slots[c.direction] ??= {epoch:0,selected:null,prepared:null,intent:null}
    let outcome = 'ok'
    try {
      requireValue(!slot.connection || slot.connection === c.connection_id,'direction already owned')
      requireValue(c.epoch >= slot.epoch,'stale epoch')
      if (c.action === 'reconcile') {
        t.observe(c.direction)
        // Only a read of the running listener can resolve the old uncertain intent.
        if (slot.intent && c.epoch >= slot.epoch) slot.intent = null
      } else if (c.action === 'check') {
        const profile = pinnedProfile(this,slot,c)
        await t.check(profile,c.revision,c.mode === 'live')
      } else {
        requireValue(!slot.intent,'prior activation requires reconciliation')
        if (slot.epoch === c.epoch) requireValue(slot.operation === c.operation_id,'epoch owned by a different operation')
        else {
          slot.epoch = c.epoch
          slot.connection = c.connection_id
          slot.operation = c.operation_id
          slot.prepared = null
          this.save()
        }
        if (c.action === 'discard-prepared') {
          slot.prepared = null
          await t.discardCandidate(c.direction,c.profile_id)
        }
        else {
          const profile = pinnedProfile(this,slot,c)
          this.baseline(c)
          const selected = {profile_id:c.profile_id,revision:c.revision,digest:c.digest,stamp:profile.stamp}
          if (c.action === 'prepare') {
            await t.check(profile,c.revision,false)
            slot.prepared = selected
          } else {
            requireValue(slot.prepared?.digest === c.digest && slot.prepared.revision === c.revision && slot.prepared.stamp === profile.stamp, 'revision was not prepared')
            slot.intent = c.command_id
            this.save()
            t.install(profile,c.revision)
            slot.selected = selected
            slot.prepared = null
            slot.intent = null
          }
        }
      }
    } catch(error) {
      if (error instanceof JournalError) throw error
      outcome = slot.intent ? 'unknown' : 'failed'
      if(c.action === 'reconcile') outcome = 'unknown'
      console.error('communication command', c.command_id, c.action, outcome, error.message)
    }
    let observed
    try { observed = t.observe(c.direction) } catch { outcome = 'unknown' }
    const report = this.receipt(c.command_id,outcome,observed)
    // A persistence failure terminates this process; the supervisor restores the last durable selector.
    this.save()
    return report
  }
  receipt(commandId,outcome,observed) {
    const report = {command_id:commandId,outcome,observed_revision:observed?.revision ?? null,
      observed_digest:observed?.profile.digest ?? null,sequence:++this.state.sequence,generation:this.transport.generation}
    this.state.receipts[commandId] = report
    return report
  }
}
export class Channel {
  constructor(config) {
    this.peer = endpoint(config.control)
    this.material = identity(config.control,config.control.ca)
  }
  exchange(method,path,body) {
    return jsonRequest(https,{...tlsOptions(this.peer,this.material),method,
      path:'/internal/v1/service-connection-agent/'+path,headers:{'content-type':'application/json'}},body)
  }
  async poll(controller) {
    let envelope
    try { envelope = await this.exchange('GET','commands') }
    catch(error) { console.error('control poll unavailable:',error.message); return }
    requireValue(Array.isArray(envelope.commands),'invalid command response')
    await controller.transport.updateAdmissions(envelope.admissions)
    for (const command of envelope.commands) {
      const report = await controller.execute(command)
      try {
        const response = await this.exchange('POST','reports',report)
        requireValue(typeof response.accepted === 'boolean','invalid report response')
      } catch(error) { console.error('report acknowledgement unavailable:',error.message); return }
    }
  }
}
