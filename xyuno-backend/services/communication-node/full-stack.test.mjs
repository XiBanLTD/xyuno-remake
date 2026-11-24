import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {temporaryPostgres} from '../service-admin-server/tests/helpers/postgres.ts'
import {configuredConnections} from '../service-admin-server/dist/src/runtime/connection-control.js'
import {createManagementApp} from '../service-admin-server/dist/src/api/app.js'
import {BootstrapService} from '../service-admin-server/dist/src/business/bootstrap.js'
import {RootAndDigestCredentials,LegacyResponseCleaner} from '../service-admin-server/dist/src/infrastructure/credentials.js'
import {adminListener} from '../xinyuzhou-api/dist/src/api/review-http.js'
import {caseListener} from '../xinyuzhou-api/dist/src/api/cases/archive-listener.js'
import {serve,freePort,createPKI} from './test-fixtures.mjs'
import {directions,receiver} from './config.mjs'

const {Pool}=createRequire(new URL('../service-admin-server/package.json',import.meta.url))('pg')
const local=p=>fileURLToPath(new URL(p,import.meta.url))
async function eventually(read,description) {
  const end=Date.now()+40000
  while(Date.now()<end) { if(await read()) return;await wait(150) }
  throw Error('Timed out: '+description)
}

test('real management HTTP and PostgreSQL publish two directions through child agents to both production application listeners', {timeout:100000}, async t=>{
  const postgres=temporaryPostgres(),pool=new Pool(postgres.config)
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'xyuno-connected-stack-'))
  const {file,certs,issue}=createPKI(temp)
  const children=[],servers=[],agents={}
  t.after(async()=>{
    await Promise.all(children.map(async({child,exited})=>{child.kill();await exited}))
    await Promise.all(servers.map(server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})))
    await pool.end();postgres.close();fs.rmSync(temp,{recursive:true,force:true})
  })
  const nodes=['business','client']
  const fingerprints={}
  for(const node of nodes) fingerprints[node]=issue(node,'data-ca')
  for(const node of [...nodes.map(n=>n+'-agent'),'control']) fingerprints[node]=issue(node,'control-ca')
  await pool.query("CREATE SCHEMA platform; CREATE TABLE platform.accounts(id text,role text,disabled integer); INSERT INTO platform.accounts VALUES ('op','superadmin',0)")
  await pool.query(fs.readFileSync(local('../service-admin-server/migrations/006-service-connections.sql'),'utf8'))

  const credentials={},ports={},candidates={},profiles={}
  const calls=[]
  for(const direction of directions){
    const token=randomUUID()
    credentials[direction]=token
    fs.writeFileSync(file(direction),token,{mode:0o600})
    candidates[direction]=await freePort()
    profiles[direction]={profile_id:direction,environment:'test',direction,label:direction,endpoint_refs:['endpoint-v1'],timeout_profile_ref:'probe-v1',
      bindings:nodes.map(node_id=>({node_id,role:receiver(direction)===node_id?'receiver':'caller',certificate_ref:node_id+'-v1',trust_ref:'ca-v1',credential_ref:direction+'-v1'}))}
  }
  const apps={
    client:adminListener(credentials[directions[0]],async input=>{calls.push(input);return {tenant_id:input.actor.tenant_id}}),
    business:caseListener(credentials[directions[1]],async event=>{calls.push(event)})
  }
  for(const node of nodes) {
    ports[node]={app:await serve(apps[node])};servers.push(apps[node])
    for(const direction of directions) ports[node][direction]=await freePort()
  }
  const ctlPort=await freePort()
  fs.writeFileSync(file('catalog.json'),JSON.stringify({profiles:Object.values(profiles),nodes:nodes.map(node_id=>({
    node_id,environment:'test',fingerprint256:fingerprints[node_id+'-agent']
  }))}))
  const options={catalogFile:file('catalog.json'),listener:{host:'127.0.0.1',port:ctlPort,certFile:certs.control.cert,keyFile:certs.control.key,agentCaFile:file('control-ca.pem')}}
  fs.writeFileSync(file('control.json'),JSON.stringify({postgres:postgres.config,serviceConnections:options}))
  function launch(entry,args,env={}) {
    const child=spawn(process.execPath,[entry,...args],{env:{...process.env,...env},stdio:['ignore','pipe','pipe']})
    child.stderr.on('data',data=>{ if(!data.toString().includes('control poll unavailable: connect ECONNREFUSED')) process.stderr.write(data) })
    const exited=new Promise(resolve=>child.once('exit',resolve))
    children.push({child,exited});return child
  }
  const ctl=launch(local('../service-admin-server/dist/src/runtime/connection-control-main.js'),[],{SERVICE_ADMIN_CONFIG:file('control.json')})
  await new Promise((resolve,reject)=>{ctl.stdout.once('data',resolve);ctl.once('exit',code=>reject(Error('control exited '+code)));ctl.once('error',reject)})
  for(const node of nodes){
    const other=nodes.find(n=>n!==node)
    const cfg={node_id:node,environment:'test',service:node,state_dir:file(node+'-state'),listeners:{},profiles:{},
      control:{...certs[node+'-agent'],ca:file('control-ca.pem'),address:'127.0.0.1',port:ctlPort,servername:'control.test',fingerprint:fingerprints.control},
      identities:{[node+'-v1']:certs[node]},trust:{'ca-v1':file('data-ca.pem')},credentials:{},timeouts:{'probe-v1':5000}}
    for(const d of directions) {
      cfg.listeners[d]={address:'127.0.0.1',port:ports[node][d],application_port:ports[node].app}
      cfg.credentials[d+'-v1']=file(d)
      cfg.profiles[d]={profile:profiles[d],candidate_port:candidates[d],peers:[{node_id:other,endpoint_ref:'endpoint-v1',
        address:'127.0.0.1',port:ports[other][d],candidate_port:candidates[d],servername:other+'.test',fingerprint:fingerprints[other]}]}
    }
    fs.writeFileSync(file(node+'.json'),JSON.stringify(cfg))
    agents[node]=launch(local('./main.mjs'),[file(node+'.json')])
  }
  // The fixture supplies the authenticated operator. Authorization for each dispatch is read from PostgreSQL.
  const session='Bearer ams-'+randomUUID()
  const bootstrap=new BootstrapService({findActiveManagementPrincipal:async()=>undefined,listDealerApplications:async()=>[]},
    new RootAndDigestCredentials(randomUUID()),{settings:{},voices:[],clientUrl:'',configuredSnCount:0,promptVariable:''},undefined,
    async header=>header===session?{id:'op',name:'operator',role:'superadmin'}:undefined)
  const management=http.createServer(createManagementApp(bootstrap,new LegacyResponseCleaner([]),{serviceConnections:configuredConnections(pool,options)}))
  const managementPort=await serve(management);servers.push(management)
  const root='http://127.0.0.1:'+managementPort+'/api/service-connections'
  async function api(route,body) {
    const response=await fetch(root+route,{method:body?'POST':'GET',headers:{authorization:session,'idempotency-key':randomUUID(),'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined})
    const result=await response.json()
    assert.equal(response.status,200,JSON.stringify(result));return result
  }
  await eventually(async()=>Number((await pool.query('SELECT count(*) AS n FROM platform.service_connection_agents')).rows[0].n)===2,'both authenticated node heartbeats')
  await Promise.all(directions.map(async d=>{
    const connection=await api('',{environment:'test',direction:d,name:d,profile_id:d,reason:'integration'})
    const base='/'+connection.id
    const probe=await api(base+'/tests',{revision:1})
    await eventually(async()=>{const r=await api(base+'/tests/'+probe.operation_id);assert.notEqual(r.status,'failed',JSON.stringify(r));return r.status==='passed'},'real candidate probe')
    const activation=await api(base+'/activations',{revision:1,test_id:probe.operation_id,reason:'integration',control_version:(await api(base)).control_version})
    await eventually(async()=>{
      const r=await api(base+'/operations/'+activation.operation_id)
      assert.ok(!['failed','partial','unknown'].includes(r.status),JSON.stringify(r))
      return r.status==='converged' && r.nodes.every(n=>n.observed_revision===1)
    },'convergence on both nodes')
  }))
  assert.deepEqual(calls,[])
  const actor={id:'test-admin',role:'admin',tenant_id:'tenant-a'}
  const requestId=randomUUID(),eventId=randomUUID()
  const requests=[
    ['business',directions[0],'/internal/v1/publication-reviews','GET',{'x-review-actor':Buffer.from(JSON.stringify(actor)).toString('base64url'),'idempotency-key':requestId},undefined],
    ['client',directions[1],'/internal/v1/case-events','POST',{'content-type':'application/json'},JSON.stringify({event_id:eventId,case_id:'case',attempt_id:'attempt',tenant_id:'tenant-a',
      account_id:'account',status:'submitted',version:'1',domain:'review',submitted_at:new Date().toISOString(),recorded_at:new Date().toISOString(),evidence:{},outcome:{}})]
  ]
  // Allow both nodes to receive the post-convergence admission through their normal poll.
  await wait(4500)
  // A running, admitted generation survives a real independent control outage beyond the heartbeat window.
  const controlStopped=children.find(process=>process.child===ctl).exited
  ctl.kill('SIGTERM');await controlStopped
  await wait(31000)
  for(const [node,d,route,method,headers,body] of requests){
    const res=await fetch('http://127.0.0.1:'+ports[node][d]+route,{method,headers:{authorization:'Bearer '+credentials[d],...headers},body})
    const result=await res.json()
    assert.equal(res.status,200,JSON.stringify(result))
    assert.equal(result.code,'ok')
  }
  assert.equal(calls.length,2)
  assert.equal(calls[0].actor.tenant_id,actor.tenant_id)
  assert.equal(calls[0].requestId,requestId)
  assert.equal(calls[1].event_id,eventId)
  const oldBusiness=agents.business
  const stopped=children.find(process=>process.child===oldBusiness).exited
  oldBusiness.kill('SIGTERM');await stopped
  launch(local('./main.mjs'),[file('business.json')])
  await eventually(async()=>{
    try {
      const url='http://127.0.0.1:'+ports.business[directions[0]]+'/internal/v1/publication-reviews'
      return (await fetch(url)).status===503
    } catch {return false}
  },'restarted node remains closed until control can admit it')

})
