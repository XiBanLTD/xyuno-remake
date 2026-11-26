import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import {randomUUID,X509Certificate,createPrivateKey,createPublicKey} from 'node:crypto'
import {spawn,execFileSync} from 'node:child_process'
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
import {serve,freePort,createPKI,extractGeneratedBundle} from './test-fixtures.mjs'
import {directions,receiver} from './config.mjs'

const {Pool}=createRequire(new URL('../service-admin-server/package.json',import.meta.url))('pg')
const local=p=>fileURLToPath(new URL(p,import.meta.url))
async function eventually(read,description) {
  const end=Date.now()+40000
  while(Date.now()<end) { if(await read()) return;await wait(150) }
  throw Error('Timed out: '+description)
}

test('default generated Client bundle installs independent identities and publishes new endpoints through real mTLS', {timeout:110000}, async t=>{
  const postgres=temporaryPostgres(),pool=new Pool(postgres.config)
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'xyuno-connected-stack-'))
  const {file,certs,issue}=createPKI(temp)
  const children=[],servers=[],agents={}
  t.after(async()=>{
    await Promise.all(children.map(async({child,exited})=>{child.kill();await exited}))
    await Promise.all(servers.map(server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})))
    await pool.end();postgres.close();fs.rmSync(temp,{recursive:true,force:true})
  })
  const fingerprint={business:issue('business','data-ca'),'business-agent':issue('business-agent','control-ca'),control:issue('control','control-ca')}
  const publicCertificate=p=>{
    const c=new X509Certificate(fs.readFileSync(p))
    return {issuer:c.issuer,serial:c.serialNumber,fingerprint256:c.fingerprint256.replaceAll(':','').toLowerCase(),
      not_before:new Date(c.validFrom).toISOString(),not_after:new Date(c.validTo).toISOString(),revoked:false}
  }
  const trustRef='ca-'+publicCertificate(file('data-ca.pem')).fingerprint256.slice(0,24)
  await pool.query("CREATE SCHEMA platform; CREATE TABLE platform.accounts(id text,role text,disabled integer); INSERT INTO platform.accounts VALUES ('op','superadmin',0)")
  for(const migration of ['006-service-connections.sql','007-service-connection-assets.sql','008-service-connection-agent-identity.sql','009-service-connection-authorizations.sql']) await pool.query(fs.readFileSync(local('../service-admin-server/migrations/'+migration),'utf8'))
  const token=randomUUID();fs.writeFileSync(file('service.token'),token,{mode:0o600})
  const calls=[]
  const apps={client:adminListener(token,async input=>{calls.push(input);return {tenant_id:input.actor.tenant_id}}),
    business:caseListener(token,async (event,node)=>{calls.push({...event,client_node:node})})}
  const ports={},candidates={}
  for(const service of ['business','client']) {
    ports[service]={app:await serve(apps[service])};servers.push(apps[service])
    for(const direction of directions) ports[service][direction]=await freePort()
  }
  for(const direction of directions) candidates[direction]=await freePort()
  const ctlPort=await freePort()
  // The initial deployment trusts only this Admin. There is no Client, peer IP or full profile.
  const catalog={nodes:[{node_id:'business',environment:'test',fingerprint256:fingerprint['business-agent']}],profiles:[],assets:{
    bindings:directions.map(direction=>({node_id:'business',environment:'test',direction,role:receiver(direction)==='business'?'receiver':'caller',
      certificate_ref:'business-v1',certificate:publicCertificate(certs.business.cert),trust_ref:trustRef,credential_ref:'service-v1'})),
    timeouts:directions.map(direction=>({ref:'standard-v1',environment:'test',direction})),
    endpoints:directions.map(direction=>({ref:'admin-ingress-v1',node_id:'business',environment:'test',direction,address:'127.0.0.1',
      port:ports.business['client-to-business'],candidate_port:candidates['client-to-business'],servername:'business.test'}))}}
  fs.writeFileSync(file('catalog.json'),JSON.stringify(catalog))
  const options={certificateDelivery:{directory:file('generated-deliveries')},catalogFile:file('catalog.json'),adminNodeId:'business',environment:'test',credentialRef:'service-v1',
    onboarding:{allowLoopback:true,timeoutMs:300,ca:{certFile:file('data-ca.pem'),keyFile:file('data-ca.key')},
      probe:{certFile:certs.business.cert,keyFile:certs.business.key,caFile:file('data-ca.pem'),tokenFile:file('service.token')}},
    controlOnboarding:{allowLoopback:true,ca:{certFile:file('control-ca.pem'),keyFile:file('control-ca.key')}},
    listener:{host:'127.0.0.1',port:ctlPort,certFile:certs.control.cert,keyFile:certs.control.key,agentCaFile:file('control-ca.pem')}}
  options.bootstrap={control:{address:'127.0.0.1',port:ctlPort,servername:'control.test',fingerprint:fingerprint.control},allowLoopback:true}
  fs.writeFileSync(file('control.json'),JSON.stringify({postgres:postgres.config,serviceConnections:options}))
  function launch(entry,args,env={}) {
    const child=spawn(process.execPath,[entry,...args],{env:{...process.env,...env},stdio:['ignore','pipe','pipe']})
    child.stderr.on('data',data=>{if(!data.toString().includes('control poll unavailable: connect ECONNREFUSED'))process.stderr.write(data)})
    const exited=new Promise(resolve=>child.once('exit',resolve));children.push({child,exited});return child
  }
  const ctl=launch(local('../service-admin-server/dist/src/runtime/connection-control-main.js'),[],{SERVICE_ADMIN_CONFIG:file('control.json')})
  await new Promise((resolve,reject)=>{ctl.stdout.once('data',resolve);ctl.once('exit',code=>reject(Error('control exited '+code)));ctl.once('error',reject)})
  const session='Bearer ams-'+randomUUID()
  const bootstrap=new BootstrapService({findActiveManagementPrincipal:async()=>undefined,listDealerApplications:async()=>[]},
    new RootAndDigestCredentials(randomUUID()),{settings:{},voices:[],clientUrl:'',configuredSnCount:0,promptVariable:''},undefined,
    async header=>header===session?{id:'op',name:'operator',role:'superadmin'}:undefined)
  const management=http.createServer(createManagementApp(bootstrap,new LegacyResponseCleaner([]),{serviceConnections:configuredConnections(pool,options)}))
  const managementPort=await serve(management);servers.push(management)
  const root='http://127.0.0.1:'+managementPort+'/api/service-connections'
  async function api(route,body,status=200) {
    const response=await fetch(root+route,{method:body?'POST':'GET',headers:{authorization:session,'idempotency-key':randomUUID(),'content-type':'application/json'},body:body?JSON.stringify(body):undefined})
    const result=await response.json();assert.ok(!/BEGIN (?:[A-Z]+ )*PRIVATE KEY/.test(JSON.stringify(result)),'API JSON must never contain generated private material');assert.equal(response.status,status,JSON.stringify(result));return result
  }
  const before=await api('/catalog');assert.equal(before.nodes.length,1);assert.equal(before.profiles.length,0)
  const client=await api('/clients',{address:'::1',description:'New isolated internal Client',port:ports.client['business-to-client'],
    servername:'client.test',candidate_port:candidates['business-to-client'],connect_timeout_ms:1000,request_timeout_ms:500})
  assert.equal(client.status,'draft',JSON.stringify(client));assert.match(client.node_id,/^client-/)
  const base='/clients/'+client.id
  const diagnosed=await api(base+'/diagnostics',{});assert.equal(diagnosed.diagnostics[0].layers.tcp.status,'failed')
  assert.ok(before.assets.endpoints.every(endpoint=>endpoint.address!==client.address),'new Client IP was absent from deployment assets')
  const generated=await api(base+'/certificates/generate',{})
  const delivery=generated.certificate_delivery
  assert.ok(delivery?.id,'default generation returns public delivery identity')
  assert.ok(Date.parse(delivery.expires_at)>Date.now(),'delivery has a bounded download window')
  const download=await fetch(root+base+'/download?file=generated&delivery_id='+encodeURIComponent(delivery.id),{headers:{authorization:session}})
  assert.equal(download.status,200)
  assert.match(download.headers.get('content-disposition'),/attachment;.*\.tar\.gz/)
  const packageDirectory=file('generated-materials');fs.mkdirSync(packageDirectory,{mode:0o700})
  const entries=extractGeneratedBundle(Buffer.from(await download.arrayBuffer()),packageDirectory)
  const find=name=>{const matches=entries.filter(entry=>path.basename(entry.name)===name);assert.equal(matches.length,1,'package contains '+name);return matches[0]}
  assert.deepEqual(entries.filter(entry=>entry.name.endsWith('.key')).map(entry=>path.basename(entry.name)).sort(),['control.key','data.key'],'only the two Client private keys may be delivered')
  const materials={},publicKeys={}
  for(const purpose of ['data','control']) {
    const entry=generated.certificates.find(c=>c.purpose===purpose)
    assert.equal(entry.status,'complete','generated '+purpose+' certificate was registered')
    const key=find(purpose+'.key'),cert=find(purpose+'.pem')
    assert.equal(key.mode&0o077,0,'private archive member permissions')
    assert.equal(fs.statSync(key.path).mode&0o077,0,'extracted private file permissions')
    const certificate=new X509Certificate(fs.readFileSync(cert.path))
    const publicKey=createPublicKey(createPrivateKey(fs.readFileSync(key.path))).export({type:'spki',format:'der'})
    assert.ok(publicKey.equals(certificate.publicKey.export({type:'spki',format:'der'})),'generated private key matches certificate')
    assert.equal(certificate.fingerprint256.replaceAll(':','').toLowerCase(),entry.certificate.fingerprint256,'downloaded certificate is the currently registered identity')
    publicKeys[purpose]=publicKey
    materials[purpose]={...entry,cert:cert.path,key:key.path}
    find(purpose+'-ca.pem')
  }
  assert.ok(!publicKeys.data.equals(publicKeys.control),'data and control use independently generated keys')
  assert.notEqual(materials.data.certificate.fingerprint256,materials.control.certificate.fingerprint256)
  const persisted=(await pool.query('SELECT state::text AS value FROM platform.service_connection_assets')).rows
  assert.ok(persisted.every(row=>!/BEGIN (?:[A-Z]+ )*PRIVATE KEY/.test(row.value)),'database persists public metadata only')
  const registry=await api('/catalog');assert.ok(registry.nodes.some(n=>n.node_id===client.node_id))
  assert.equal(catalog.nodes.length,1,'initial deployment catalog was never changed')
  execFileSync('/bin/sh',[find('configure.sh').path],{cwd:temp,stdio:'pipe',env:{...process.env,CLIENT_INTERNAL_PORT:String(ports.client.app),
    CLIENT_OUTBOUND_PORT:String(ports.client['client-to-business']),TOKEN_FILE:file('service.token'),MATERIAL_DIR:path.dirname(materials.data.key)}})
  const installed=JSON.parse(fs.readFileSync(file('communication-node.json'),'utf8'))
  assert.equal(installed.node_id,client.node_id)
  assert.equal(installed.listeners['business-to-client'].port,client.port)
  assert.equal(installed.assets.candidate_ports['business-to-client'],client.candidate_port)
  assert.equal(installed.control.port,ctlPort)
  const cfg={}
  for(const service of ['business','client']) {
    cfg[service]={node_id:service==='business'?'business':client.node_id,environment:'test',service,allow_loopback:true,state_dir:file(service+'-state'),listeners:{},profiles:{},
      assets:{peers:{},candidate_ports:{}},control:{...(service==='business'?certs['business-agent']:materials.control),ca:file('control-ca.pem'),
        address:'127.0.0.1',port:ctlPort,servername:'control.test',fingerprint:fingerprint.control},
      identities:{[service==='business'?'business-v1':materials.data.certificate_ref]:service==='business'?certs.business:materials.data},
      trust:{[trustRef]:file('data-ca.pem')},credentials:{'service-v1':file('service.token')},timeouts:{'standard-v1':5000}}
    for(const direction of directions) {
      cfg[service].listeners[direction]={address:service==='client'?'::1':'127.0.0.1',port:ports[service][direction],application_port:ports[service].app}
      if(receiver(direction)===service) cfg[service].assets.candidate_ports[direction]=candidates[direction]
    }
    if(service==='client') cfg[service]={...installed,state_dir:file('client-state')}
    fs.writeFileSync(file(service+'.json'),JSON.stringify(cfg[service]));agents[service]=launch(local('./main.mjs'),[file(service+'.json')])
  }
  await eventually(async()=>Number((await pool.query('SELECT count(*) AS n FROM platform.service_connection_agents')).rows[0].n)===2,'generated Client control identity authenticates without catalog edits')
  const heartbeat=(await pool.query('SELECT control_fingerprint256 FROM platform.service_connection_agents WHERE node_id=$1',[client.node_id])).rows[0]
  assert.equal(heartbeat.control_fingerprint256,materials.control.certificate.fingerprint256,'heartbeat proves the downloaded current control certificate was authenticated')
  const checked=await api(base+'/tests',{});assert.ok(!checked.readiness_error,JSON.stringify(checked))
  await eventually(async()=>{const r=await api(base);assert.ok(!['failed','unknown'].includes(r.status),JSON.stringify(r));return r.status==='tested'},'facade coordinates independent directional candidate checks')
  const activated=await api(base+'/activations',{});assert.ok(!activated.readiness_error,JSON.stringify(activated))
  await eventually(async()=>{const r=await api(base);assert.ok(!['failed','unknown'].includes(r.status),JSON.stringify(r));return r.status==='converged'},'both directional operations converge')
  const links=(await api(base)).links
  assert.equal(links.length,2)
  for(const link of links) {
    const detail=await api('/'+link.connection_id)
    const profile=detail.revisions.at(-1).profile
    const target=profile.endpoints.find(e=>e.node_id===client.node_id)
    assert.equal(target.address,client.address);assert.equal(target.port,client.port);assert.equal(target.request_timeout_ms,500);assert.equal(target.connect_timeout_ms,1000)
  }
  assert.deepEqual(calls,[],'connectivity and candidate checks never call business actions')
  const actor={id:'test-admin',role:'admin',tenant_id:'tenant-a'},requestId=randomUUID(),eventId=randomUUID()
  const requests=[
    ['business','business-to-client','/internal/v1/publication-reviews','GET',{'x-review-actor':Buffer.from(JSON.stringify(actor)).toString('base64url'),'idempotency-key':requestId},undefined],
    ['client','client-to-business','/internal/v1/case-events','POST',{'content-type':'application/json'},JSON.stringify({event_id:eventId,case_id:'case',attempt_id:'attempt',tenant_id:'tenant-a',account_id:'account',status:'submitted',version:'1',domain:'review',submitted_at:new Date().toISOString(),recorded_at:new Date().toISOString(),evidence:{},outcome:{}})]
  ]
  await wait(4500)
  const controlStopped=children.find(process=>process.child===ctl).exited;ctl.kill('SIGTERM');await controlStopped
  await wait(31000)
  for(const [service,direction,route,method,headers,body] of requests) {
    const res=await fetch('http://127.0.0.1:'+ports[service][direction]+route,{method,headers:{authorization:'Bearer '+token,...headers},body})
    const result=await res.json();assert.equal(res.status,200,JSON.stringify(result));assert.equal(result.code,'ok')
  }
  assert.equal(calls.length,2);assert.equal(calls[0].actor.tenant_id,actor.tenant_id);assert.equal(calls[0].requestId,requestId);assert.equal(calls[1].event_id,eventId)
  assert.equal(calls[1].client_node,client.node_id,'Business receives the verified sending Client deployment from its node')
  const stopped=children.find(process=>process.child===agents.business).exited;agents.business.kill('SIGTERM');await stopped
  launch(local('./main.mjs'),[file('business.json')])
  await eventually(async()=>{try{return(await fetch('http://127.0.0.1:'+ports.business['business-to-client']+'/internal/v1/publication-reviews')).status===503}catch{return false}},'restarted node remains isolated without control admission')
})
