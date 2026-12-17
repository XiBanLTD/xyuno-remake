import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import net from 'node:net'
import { constants, randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream'
import { directions, receiver, requireValue, port, authorizedApi } from './config.mjs'

const probe = '/internal/v1/communication-check'
const tlsPolicy = { minVersion:'TLSv1.2', secureOptions:constants.SSL_OP_NO_TICKET, sessionTimeout:1 }
const fingerprint = cert => cert.fingerprint256?.replaceAll(':','').toLowerCase()
export function tlsOptions(peer, material, targetPort = peer.port) {
  return {...tlsPolicy, ...material, host:peer.address, port:targetPort, servername:peer.servername, agent:false,
    rejectUnauthorized:true, checkServerIdentity:(_, cert) => tls.checkServerIdentity(peer.servername, cert) ||
      (fingerprint(cert) !== peer.fingerprint ? Error('unregistered peer identity') : undefined)}
}
export function jsonRequest(client, options, body, timeout = 10000) {
  return new Promise((resolve,reject) => {
    const req = client.request(options, res => {
      const chunks = []
      let size = 0
      res.on('data', chunk => {
        size += chunk.length
        if (size > 256 * 1024) res.destroy(Error('response too large'))
        else chunks.push(chunk)
      })
      res.on('error',reject)
      res.on('end', () => {
        try {
          requireValue(res.statusCode === 200, 'unexpected peer response ' + res.statusCode)
          resolve(JSON.parse(Buffer.concat(chunks).toString()))
        } catch (e) { reject(e) }
      })
    })
    const deadline = setTimeout(() => req.destroy(Error('request deadline')), timeout)
    req.on('close', () => clearTimeout(deadline))
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}
export function route(direction, request) {
  const [path] = request.url.split('?')
  if (!/^\/internal\/v1\/[\w%./~-]+$/.test(path) || path.includes('//') ||
      /%(?:25|2f|5c|2e)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(path)) return false
  if (direction === directions[1]) return ['/internal/v1/case-events','/internal/v1/generation-reviews/case-results','/internal/v1/generation-reviews/result-notifications','/internal/v1/ingest/entities','/internal/v1/ingest/metrics','/internal/v1/ingest/checkpoints','/internal/v1/inference-moderation','/internal/v1/inference-moderation/unavailable','/internal/v1/inference-moderation/blocked'].includes(path) && request.method === 'POST' ||
    (path === '/internal/v1/taxonomy' || path === '/internal/v1/taxonomy/snapshot' || path === '/internal/v1/ingest/settings' || /^\/internal\/v1\/case-results\/[\w.:-]+\/[\w.:%-]+$/.test(path) ||
     /^\/internal\/v1\/guardrail-policies\/[\w.%~-]+$/.test(path)) && request.method === 'GET'
  if (path === '/internal/v1/case-display' || /^\/internal\/v1\/credit-grant-orders\/(execute|receipt)$/.test(path)) return request.method === 'POST'
  return /^\/internal\/v1\/(publication-reviews|business-admin)(\/|$)/.test(path) &&
    ['GET','HEAD','PATCH','PUT','POST','DELETE'].includes(request.method)
}
// Written only by the receiving node from the verified mTLS peer; a caller-supplied copy is dropped.
// Client servers share one database and are interchangeable, so this identifies the sender for audit only.
export const peerNodeHeader = 'x-xyuno-peer-node'
const nodeHeaders = new Set([peerNodeHeader])
const hop = new Set(['host','connection','keep-alive','transfer-encoding','trailer','upgrade','proxy-authenticate','proxy-authorization','proxy-connection','te','expect'])
function headers(message, extra = {}) {
  const clean = Object.create(null)
  const nominated = new Set((message.headers.connection || '').toLowerCase().split(',').map(x=>x.trim()))
  for (const key of nominated) {
    if (key && !hop.has(key) && Object.hasOwn(message.headersDistinct,key)) throw Error('ambiguous hop-by-hop header')
  }
  for (const [key, values] of Object.entries(message.headersDistinct)) {
    if (hop.has(key) || nominated.has(key) || nodeHeaders.has(key) || key === 'forwarded' || key === 'x-real-ip' || key.startsWith('x-forwarded-') || key.startsWith('x-ssl-')) continue
    if (values.length > 1 && key !== 'set-cookie') throw Error('ambiguous headers')
    clean[key] = values.length === 1 ? values[0] : values
  }
  return {...clean,...extra,connection:'close'}
}

function fail(res,status) {
  if (res.headersSent) res.destroy()
  else { res.writeHead(status, {connection:'close'}); res.end() }
}
// A request for a known path that the operator has not authorized is refused on both nodes, whoever sent it.
// Only the direction, method and path prefix are logged, never the request content.
function forbidApi(res,direction,req) {
  console.warn('api not authorized',direction,req.method,req.url.split('?')[0].split('/').slice(0,5).join('/'))
  if (res.headersSent) { res.destroy(); return }
  res.writeHead(403,{'content-type':'application/json',connection:'close'})
  res.end(JSON.stringify({code:'api_not_authorized',data:null,message:'该 API 未在服务间通信中授权。'}))
}
function forward(req,res,client,options,budget = {},extra = {}) {
  let transfer
  let connectTimer
  try {
    transfer = client.request({...options, method:req.method, path:req.url, headers:headers(req,extra)}, upstream => {
      try {
        if ([300,301,302,303,305,307,308].includes(upstream.statusCode)) { upstream.destroy(); res.destroy(); return }
        res.writeHead(upstream.statusCode, headers(upstream))
        pipeline(upstream,res,()=>{})
      } catch { upstream.destroy(); res.destroy() }
    })
  } catch { fail(res,400); return }
  if (budget.connect_timeout_ms) {
    connectTimer = setTimeout(()=>transfer.destroy(Error('upstream connect timeout')),budget.connect_timeout_ms)
    transfer.once('socket',socket=>socket.once(client === https ? 'secureConnect' : 'connect',()=>clearTimeout(connectTimer)))
  }
  transfer.once('close',()=>clearTimeout(connectTimer))
  // Start response inactivity accounting once the upload has finished; streaming chunks
  // refresh the socket timeout and do not impose a total lifetime on a response.
  if (budget.request_timeout_ms) transfer.once('finish',()=>transfer.setTimeout(budget.request_timeout_ms,()=>transfer.destroy(Error('upstream response idle timeout'))))
  // Preserve the caller's transport-failure classification for an indeterminate delivery.
  transfer.on('error',()=>res.destroy())
  req.on('error',()=>transfer.destroy())
  res.on('close',()=>{ if (!res.writableFinished) transfer.destroy() })
  req.pipe(transfer)
}
function listen(server, host, number) {
  return new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(port(number),host,()=>{server.off('error',reject);resolve()})
  })
}
export class Transport {
  constructor(config) {
    this.config = config
    this.active = new Map()
    this.admitted = new Set()
    this.servers = []
    this.candidates = new Map()
    this.listeners = new Map()
    this.serial = 0
    this.generation = randomUUID()
  }
  async start() {
    try {
      for (const [direction, binding] of Object.entries(this.config.listeners)) {
        requireValue(directions.includes(direction), 'invalid direction')
        const receiving = receiver(direction) === this.config.service
        if (receiving) {
          requireValue(net.isIP(binding.address), 'receiver listen address must be a registered IP')
          port(binding.application_port)
        }
        const server = receiving ? this.secureServer(() => this.active.get(direction), false) :
          http.createServer((req,res)=>{
            const selected = this.active.get(direction)
            if (!this.ready(direction)) { fail(res,503); return }
            if (!route(direction,req)) { fail(res,404); return }
            if (!authorizedApi(selected.profile.authorization,req.method,req.url)) { forbidApi(res,direction,req); return }
            const peer = selected.profile.peers[this.serial++ % selected.profile.peers.length]
            forward(req,res,https,tlsOptions(peer,selected.profile.material),peer)
          })
        this.servers.push(server)
        await listen(server, receiving ? binding.address : '127.0.0.1',binding.port)
        this.listeners.set(direction,server)
      }
    } catch(e) { await this.close(); throw e }
  }
  async candidate(profile) {
    const direction = profile.direction
    const current = this.candidates.get(direction)
    if (current?.profile.id === profile.id && current.profile.digest === profile.digest) {
      requireValue(current.profile.stamp === profile.stamp, 'candidate material changed under same reference')
      return current.server
    }
    if (current && current.profile.candidate_port === profile.candidate_port) {
      current.server.setSecureContext({...tlsPolicy,...profile.material})
      current.profile = profile
      current.server.closeAllConnections()
      return current.server
    }
    const slot = {profile}
    const server = this.secureServer(()=>({profile:slot.profile,revision:null}),true,profile.material)
    await listen(server,this.config.listeners[direction].address,profile.candidate_port)
    slot.server = server
    if (current) await this.discardCandidate(direction,current.profile.id)
    this.candidates.set(direction,slot)
    return server
  }
  async discardCandidate(direction,id) {
    const slot = this.candidates.get(direction)
    if (slot?.profile.id !== id) return
    this.candidates.delete(direction)
    await new Promise(resolve => {slot.server.close(resolve); slot.server.closeAllConnections()})
  }
  ready(direction) {
    return this.admitted.has(direction)
  }
  async updateAdmissions(admissions) {
    requireValue(Array.isArray(admissions),'missing admissions from control plane')
    for (const [direction, actual] of this.active) {
      const allowed = admissions.some(a => a.direction === direction && a.digest === actual.profile.digest && a.revision === actual.revision)
      if (!allowed) { this.admitted.delete(direction); continue }
      if (!this.ready(direction)) {
        try { await this.check(actual.profile,actual.revision,true) }
        catch (e) { console.error('admission probe failed',direction,e.message); continue }
      }
      this.admitted.add(direction)
    }
  }
  secureServer(selected, candidate, material = {}) {
    return https.createServer({...tlsPolicy,...material,requestCert:true,rejectUnauthorized:true},async(req,res)=>{
      const current = selected()
      const cert = req.socket.getPeerCertificate()
      const peer = current?.profile.peers.find(p=>p.fingerprint === fingerprint(cert) && !tls.checkServerIdentity(p.servername,cert))
      if (!current || req.socket.isSessionReused() || !req.socket.authorized || !peer || Date.parse(cert.valid_to) <= Date.now()) { fail(res,403); return }
      const p = current.profile
      if (req.url === probe && req.method === 'POST') {
        try {
          requireValue(!req.headers['transfer-encoding'] && Number(req.headers['content-length'] || 0) === 0, 'probe accepts no body')
          if (req.headers['x-communication-challenge'] === undefined && req.headers['x-communication-digest'] === undefined) {
            // The normal installation diagnostic uses the application's protocol,
            // not the candidate challenge protocol. Preserve its actual response.
            requireValue(!candidate && req.headers.authorization === 'Bearer '+p.token, 'diagnostic credentials differ')
            if (!this.ready(p.direction)) { fail(res,503); return }
            forward(req,res,http,{host:'127.0.0.1',port:this.config.listeners[p.direction].application_port,agent:false},
              {connect_timeout_ms:p.timeout,request_timeout_ms:p.timeout}, {[peerNodeHeader]:peer.node_id})
            return
          }
          const challenge = req.headers['x-communication-challenge']
          requireValue(typeof challenge === 'string' && /^[0-9a-f-]{36}$/.test(challenge) &&
            req.headers['x-communication-digest'] === p.digest && req.headers.authorization === 'Bearer '+p.token, 'probe credentials or profile differ')
          await this.checkApp(p)
          res.writeHead(200,{'content-type':'application/json',connection:'close'})
          res.end(JSON.stringify({environment:this.config.environment,direction:p.direction,node_id:this.config.node_id,digest:p.digest,revision:current.revision,challenge}))
        } catch { fail(res,403) }
        return
      }
      if (candidate || !route(p.direction,req)) { fail(res,404); return }
      if (!authorizedApi(p.authorization,req.method,req.url)) { forbidApi(res,p.direction,req); return }
      if (!this.ready(p.direction)) { fail(res,503); return }
      forward(req,res,http,{host:'127.0.0.1',port:this.config.listeners[p.direction].application_port,agent:false},p.budget,{[peerNodeHeader]:peer.node_id})
    })
  }
  async checkApp(profile) {
    const result = await jsonRequest(http,{host:'127.0.0.1',port:this.config.listeners[profile.direction].application_port,
      method:'POST',path:probe,agent:false,headers:{authorization:'Bearer '+profile.token}},undefined,profile.timeout)
    const service = receiver(profile.direction) === 'client' ? 'client' : 'business-admin'
    requireValue(result.code === 'ok' && result.data?.service === service && result.data.protocol === 'mtls-proxy-v1', 'unexpected application identity')
  }
  async check(profile,revision,live) {
    const observed = this.observe(profile.direction)
    if(live) requireValue(observed?.profile.digest === profile.digest && observed.profile.stamp === profile.stamp && observed.revision === revision, 'live version mismatch')
    if(profile.role === 'receiver') {
      const server = live ? this.listeners.get(profile.direction) : await this.candidate(profile)
      requireValue(server?.listening, 'probe listener unavailable')
      await this.checkApp(profile)
      return
    }
    const deadline = Date.now() + 10000
    for(const peer of profile.peers) {
      const timeout = Math.min(profile.timeout,deadline-Date.now())
      requireValue(timeout > 0,'probe deadline expired')
      const challenge = randomUUID()
      const result = await jsonRequest(https,{...tlsOptions(peer,profile.material,live ? peer.port : peer.candidate_port),
        method:'POST',path:probe,headers:{authorization:'Bearer '+profile.token,'x-communication-challenge':challenge,'x-communication-digest':profile.digest}},undefined,timeout)
      requireValue(result.environment === this.config.environment && result.direction === profile.direction && result.node_id === peer.node_id && result.digest === profile.digest && result.challenge === challenge &&
        result.revision === (live ? revision : null), 'probe response mismatch')
    }
  }
  observe(direction) {
    requireValue(this.listeners.get(direction)?.listening,'runtime listener unavailable')
    return this.active.get(direction)
  }
  install(profile,revision) {
    this.observe(profile.direction)
    if(profile.role === 'receiver') this.listeners.get(profile.direction).setSecureContext({...tlsPolicy,...profile.material})
    this.admitted.delete(profile.direction)
    this.active.set(profile.direction,{profile,revision})
  }
  async close() {
    const all = [...this.servers,...Array.from(this.candidates.values(),slot=>slot.server)]
    await Promise.all(all.filter(s=>s.listening).map(s=>new Promise(resolve=>{
      s.close(resolve);s.closeAllConnections()
    })))
  }
}
