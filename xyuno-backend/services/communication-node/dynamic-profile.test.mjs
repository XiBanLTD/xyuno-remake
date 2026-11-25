import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import {randomUUID,X509Certificate} from 'node:crypto'
import {Controller} from './controller.mjs'
import {Transport,jsonRequest} from './transport.mjs'
import {digest} from './config.mjs'
import {createPKI,serve,freePort} from './test-fixtures.mjs'

test('authenticated public endpoints execute over mTLS, enforce stream idle budgets and recover durably',{timeout:15000},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'xyuno-dynamic-profile-'))
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}))
  const {file,certs,issue}=createPKI(temp)
  const pins={business:issue('business','data-ca'),client:issue('client','data-ca')}
  const token=randomUUID()
  fs.writeFileSync(file('token'),token,{mode:0o600})
  let calls=0
  const application=http.createServer((req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+token)
    if(req.url==='/internal/v1/communication-check') {
      res.end(JSON.stringify({code:'ok',data:{service:'client',protocol:'mtls-proxy-v1'}}));return
    }
    calls++
    if(req.headers['x-test-idle']) { req.resume(); return }
    if(req.headers['x-test-stream']) {
      let count=0
      const interval=setInterval(()=>{res.write('chunk');if(++count===5){clearInterval(interval);res.end()}},60)
      res.once('close',()=>clearInterval(interval));return
    }
    res.end('{"accepted":true}')
  })
  const appPort=await serve(application)
  t.after(()=>application.close())
  const direction='business-to-client'
  const ports={business:await freePort(),client:await freePort(),candidate:await freePort()}
  const base={environment:'test',direction,profile_id:'editable-profile',label:'Initial',client_names:{client:'展示名称不决定身份'},endpoint_refs:['client-endpoint-v1'],timeout_profile_ref:'probe-v1',
    bindings:['business','client'].map(node_id=>{
      const certificate=new X509Certificate(fs.readFileSync(certs[node_id].cert))
      return {node_id,role:node_id==='business'?'caller':'receiver',certificate_ref:node_id+'-v1',trust_ref:'ca-v1',credential_ref:'token-v1',
        certificate:{issuer:certificate.issuer,serial:certificate.serialNumber,fingerprint256:pins[node_id],revoked:false,
          not_before:new Date(certificate.validFrom).toISOString(),not_after:new Date(certificate.validTo).toISOString()}}
    })}
  base.endpoints=['business','client'].map(node_id=>({ref:node_id==='client'?'client-endpoint-v1':'admin-endpoint-v1',node_id,
    address:'127.0.0.1',port:ports[node_id],candidate_port:ports.candidate,servername:node_id+'.test',fingerprint:pins[node_id],
    connect_timeout_ms:1000,request_timeout_ms:120}))
  const configs={},transports={},controllers={}
  for(const service of ['client','business']) {
    configs[service]={service,allow_loopback:true,node_id:service,environment:'test',state_dir:file(service+'-state'),profiles:{},
      listeners:{[direction]:{address:'127.0.0.1',port:ports[service],application_port:appPort}},
      identities:{[service+'-v1']:certs[service]},trust:{'ca-v1':file('data-ca.pem')},credentials:{'token-v1':file('token')},timeouts:{'probe-v1':5000},
      assets:{peers:{},candidate_ports:{[direction]:ports.candidate}}}
    transports[service]=new Transport(configs[service]);await transports[service].start()
    t.after(()=>transports[service].close())
    controllers[service]=new Controller(configs[service],transports[service])
  }
  function command(node,profile,action,revision=1,epoch=1) {
    return {command_id:randomUUID(),node_id:node,environment:'test',direction,connection_id:'connection',operation_id:'operation-'+epoch,
      epoch,revision,action,profile_id:profile.profile_id,profile,digest:digest(profile),mode:'candidate',
      expected_revision:revision===1?null:1,expected_digest:revision===1?null:digest(base)}
  }
  for(const node of ['client','business']) for(const profile of [
    {...base,endpoint_refs:['unknown-v1']},
    {...base,bindings:base.bindings.map(binding=>binding.node_id===node?{...binding,certificate_ref:'not-deployed-v1'}:binding)},
    {...base,url:'http://169.254.169.254/'},
    {...base,bindings:base.bindings.map(binding=>binding.node_id===node?{...binding,key:'/tmp/private-key'}:binding)},
  ]) {
    const rejected=await controllers[node].execute(command(node,profile,'check'))
    assert.equal(rejected.outcome,'failed')
    assert.equal(controllers[node].state.profiles[digest(profile)],undefined)
  }
  const badDigest=command('client',base,'check');badDigest.digest='0'.repeat(64)
  assert.equal((await controllers.client.execute(badDigest)).outcome,'failed')
  for(const revision of [1,2]) {
    // Editing an existing ID yields another immutable digest and reuses the candidate port.
    const profile=revision===1?base:{...base,label:'Edited without deployment'}
    for(const action of ['check','prepare','activate']) for(const node of ['client','business']) {
      const report=await controllers[node].execute(command(node,profile,action,revision,revision))
      assert.equal(report.outcome,'ok',action+' '+node+' '+revision)
    }
    for(const node of ['client','business']) await transports[node].updateAdmissions([{direction,revision,digest:digest(profile)}])
    assert.equal(calls,0,'candidate and live probes do not invoke business routes')
  }
  const edited={...base,label:'Edited without deployment'}
  const api={host:'127.0.0.1',port:ports.business,method:'POST',path:'/internal/v1/business-admin/products',headers:{authorization:'Bearer '+token}}
  assert.deepEqual(await jsonRequest(http,api),{accepted:true})
  assert.equal(calls,1)
  assert.deepEqual(configs.business.profiles,{})
  const durable=JSON.parse(fs.readFileSync(file('business-state/journal.json'),'utf8'))
  assert.equal(Object.keys(durable.profiles).length,2)
  assert.equal(JSON.stringify(durable).includes(token),false)
  assert.equal(JSON.stringify(durable).includes('PRIVATE KEY'),false)
  // Control outage keeps admitted processes running; a fresh generation must be admitted again.
  assert.deepEqual(await jsonRequest(http,api),{accepted:true})
  await transports.business.close()
  const freshConfig=structuredClone(configs.business);delete freshConfig.runtimeProfiles
  transports.business=new Transport(freshConfig);await transports.business.start()
  controllers.business=new Controller(freshConfig,transports.business)
  assert.equal(transports.business.observe(direction).profile.digest,digest(edited))
  assert.equal(transports.business.ready(direction),false)
  await assert.rejects(jsonRequest(http,api),/503/)
  await transports.business.updateAdmissions([{direction,revision:2,digest:digest(edited)}])
  assert.deepEqual(await jsonRequest(http,api),{accepted:true})
  const streamed=await new Promise((resolve,reject)=>{
    const req=http.request({...api,headers:{...api.headers,'x-test-stream':'1'}},res=>{let body='';res.on('data',chunk=>body+=chunk);res.once('end',()=>resolve(body));res.once('error',reject)})
    req.once('error',reject);req.end()
  })
  assert.equal(streamed,'chunk'.repeat(5),'active stream can outlive the configured idle timeout')
  await assert.rejects(jsonRequest(http,{...api,headers:{...api.headers,'x-test-idle':'1'}}),error=>error.code==='ECONNRESET')
  assert.equal(calls,5,'idle timeout does not automatically retry a business request')
  // A TCP accept without a TLS handshake must honor the configured connect budget.
  await transports.client.close()
  const pendingSockets=new Set()
  const stalled=net.createServer(socket=>{pendingSockets.add(socket);socket.once('close',()=>pendingSockets.delete(socket))})
  await new Promise(resolve=>stalled.listen(ports.client,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>{for(const socket of pendingSockets)socket.destroy();stalled.close(resolve)}))
  const started=Date.now()
  await assert.rejects(jsonRequest(http,api),error=>error.code==='ECONNRESET')
  assert.ok(Date.now()-started<2500,'TLS connect timeout uses the configured 1000ms budget')
  assert.equal(calls,5,'a failed TLS connection never invokes or retries the application')
  // An already tested digest cannot be reinterpreted with changed local material policy.
  freshConfig.timeouts['probe-v1']=999
  const drift=await controllers.business.execute({...command('business',edited,'check',2,2),mode:'live'})
  assert.equal(drift.outcome,'failed')
  assert.equal(calls,5)
  await transports.business.close()
  transports.business=new Transport(freshConfig);await transports.business.start()
  assert.throws(()=>new Controller(freshConfig,transports.business),/installed material differs/)
  assert.equal(transports.business.ready(direction),false)
})
