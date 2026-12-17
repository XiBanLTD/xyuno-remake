import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import {Transport,tlsOptions,jsonRequest} from './transport.mjs'
import {Controller,Channel} from './controller.mjs'
import {directions,receiver,digest,loadProfile,identity} from './config.mjs'

import {serve,freePort,createPKI} from './test-fixtures.mjs'

test('both directions use real mTLS, candidate isolation, activation fencing, independent management and disk recovery',{timeout:15000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xyuno-wire-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const {file,certs,issue}=createPKI(dir)
  const fingerprints={}
  for (const name of ['business','client','stranger']) fingerprints[name]=issue(name,'data-ca')
  for (const name of ['control','business-agent']) fingerprints[name]=issue(name,'control-ca')
  const businessCalls=[]
  const firstUpload=Promise.withResolvers()
  const firstDownload=Promise.withResolvers()
  const finishDownload=Promise.withResolvers()
  const configs={}
  const transports={}
  const controllers={}
  const profiles={}
  const ports={}
  const candidates={}
  const secrets={}
  const appProbeResponses={}
  for(const direction of directions) {
    secrets[direction]=randomUUID()
    fs.writeFileSync(file(direction),secrets[direction],{mode:0o600})
    candidates[direction]=await freePort()
    profiles[direction]={profile_id:direction,environment:'test',direction,label:direction,
      endpoint_refs:['ingress'],timeout_profile_ref:'probe-5s',bindings:['business','client'].map(node_id=>({
        node_id,role:receiver(direction)===node_id?'receiver':'caller',certificate_ref:node_id,trust_ref:'data-ca',
        credential_ref:node_id==='business'?'shared-catalog-v1':direction
      })),
      // Client to Business carries an explicit API authorization that leaves out the checkpoints path.
      ...(direction==='client-to-business'?{api_authorization:{rules:[
        {id:'case.events',methods:['POST'],path:'/internal/v1/case-events',allowed:true},
        {id:'ingest.entities',methods:['POST'],path:'/internal/v1/ingest/entities',allowed:true},
        {id:'ingest.metrics',methods:['POST'],path:'/internal/v1/ingest/metrics',allowed:true},
        {id:'ingest.settings',methods:['GET'],path:'/internal/v1/ingest/settings',allowed:true},
        {id:'case.results',methods:['GET'],path:'/internal/v1/case-results/:domain/:case_id',allowed:true},
        {id:'case.generation-results',methods:['POST'],path:'/internal/v1/generation-reviews/case-results',allowed:true},
        {id:'case.result-notifications',methods:['POST'],path:'/internal/v1/generation-reviews/result-notifications',allowed:true},
        {id:'taxonomy.read',methods:['GET'],path:'/internal/v1/taxonomy',allowed:true},
        {id:'taxonomy.snapshot',methods:['GET'],path:'/internal/v1/taxonomy/snapshot',allowed:true},
        {id:'guardrails.blocked',methods:['POST'],path:'/internal/v1/inference-moderation/blocked',allowed:true},
        {id:'ingest.checkpoints',methods:['POST'],path:'/internal/v1/ingest/checkpoints',allowed:false},
      ]}}:{})}
  }
  for(const service of ['business','client']) {
    ports[service]={}
    const app=http.createServer(async(req,res)=>{
      const direction=directions.find(d=>receiver(d)===service)
      if(req.headers.authorization!=='Bearer '+secrets[direction]) {res.writeHead(401);res.end();return}
      if(req.url==='/internal/v1/communication-check') {
        const response=appProbeResponses[service]
        res.writeHead(response?.status ?? 200,{'content-type':'application/json'})
        res.end(JSON.stringify(response?.body ?? {code:'ok',data:{service:service==='client'?'client':'business-admin',protocol:'mtls-proxy-v1'},source:service+'-application'}));return
      }
      if (req.headers['x-test-drop']) { req.socket.destroy();return }
      if (req.headers['x-test-stream']) {
        req.once('data',()=>firstUpload.resolve())
        for await (const chunk of req) { /* consume using socket backpressure */ }
        res.write('first'); await finishDownload.promise;res.end('second');return
      }
      const chunks=[]
      for await(const chunk of req) chunks.push(chunk)
      businessCalls.push({service,headers:req.headers,body:Buffer.concat(chunks).toString(),url:req.url})
      res.end(JSON.stringify({received:true}))
    })
    const appPort=await serve(app)
    t.after(()=>app.close())
    const listeners={}
    for(const direction of directions) {
      ports[service][direction]=await freePort()
      listeners[direction]={address:'127.0.0.1',port:ports[service][direction],application_port:appPort}
    }
    configs[service]={node_id:service,environment:'test',service,listeners,profiles:{},state_dir:file(service+'-state'),
      identities:{[service]:certs[service]},trust:{'data-ca':file('data-ca.pem')},timeouts:{'probe-5s':5000},
      credentials:Object.fromEntries(directions.map(d=>[d,file(d)]))}
    // Business uses one catalog reference in both directions but distinct local
    // application credentials. Client retains the legacy ref mapping format.
    if(service==='business') configs[service].credentials_by_direction=Object.fromEntries(directions.map(d=>[d,{'shared-catalog-v1':file(d)}]))
  }
  for (const service of ['business','client']) {
    const other=service==='business'?'client':'business'
    for(const direction of directions) configs[service].profiles[direction]={profile:profiles[direction],candidate_port:candidates[direction],
      peers:[{node_id:other,endpoint_ref:'ingress',address:'127.0.0.1',port:ports[other][direction],candidate_port:candidates[direction],
        servername:other+'.test',fingerprint:fingerprints[other]}]}
    const tr=transports[service]=new Transport(configs[service])
    await tr.start()
    t.after(()=>transports[service].close())
    controllers[service]=new Controller(configs[service],tr)
  }
  function command(node,direction,action,overrides={}) {
    return {command_id:randomUUID(),operation_id:direction,connection_id:direction,node_id:node,direction,environment:'test',
      epoch:action==='check'?0:1,action,revision:1,digest:digest(profiles[direction]),profile_id:direction,
      expected_revision:null,expected_digest:null,mode:'candidate',...overrides}
  }
  let activateCommand
  for(const direction of directions) {
    const mapped=loadProfile(configs.business,direction,digest(profiles[direction]))
    assert.ok(mapped.token===secrets[direction],'direction resolves its own application credential')
    const missingRef=structuredClone(configs.business)
    missingRef.credentials['shared-catalog-v1']=file(direction)
    missingRef.credentials_by_direction[direction]={}
    assert.throws(()=>loadProfile(missingRef,direction,digest(profiles[direction])),/material path must be absolute/,
      'a configured direction cannot fall back to a legacy reference')
    const invalidFile=structuredClone(configs.business)
    invalidFile.credentials_by_direction[direction]['shared-catalog-v1']=file('data-ca.pem')
    assert.throws(()=>loadProfile(invalidFile,direction,digest(profiles[direction])),/invalid material file permissions/)
    const otherCredential=structuredClone(configs.business)
    otherCredential.credentials_by_direction[direction]['shared-catalog-v1']=file(directions.find(d=>d!==direction))
    assert.notEqual(loadProfile(otherCredential,direction,digest(profiles[direction])).stamp,mapped.stamp,
      'the material stamp pins the resolved direction credential')
    const dst=receiver(direction),src=dst==='client'?'business':'client'
    for(const phase of ['check','prepare','activate','live']) for(const node of [dst,src]){
      const c=command(node,direction,phase==='live'?'check':phase,phase==='live'?{epoch:1,mode:'live'}:{})
      const r=await controllers[node].execute(c)
      assert.equal(r.outcome,'ok',phase+' '+direction+' '+node)
      assert.equal(r.observed_revision,['activate','live'].includes(phase)?1:null)
      if(phase==='activate' && node==='client') activateCommand=c
    }
    await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/case-events',method:'POST'}),/503/)
    const admissions=directions.map(d=>({direction:d,revision:1,digest:digest(profiles[d])}))
    for (const node of [dst,src]) await transports[node].updateAdmissions(admissions)
    const p=loadProfile(configs[src],direction,digest(profiles[direction]))
    const diagnostic={...tlsOptions(p.peers[0],p.material),method:'POST',path:'/internal/v1/communication-check',
      headers:{authorization:'Bearer '+secrets[direction],'content-length':'0'}}
    const appDiagnostic=await jsonRequest(https,diagnostic)
    assert.equal(appDiagnostic.source,dst+'-application','ordinary diagnostic returns the actual backend response')
    assert.equal(appDiagnostic.data.service,dst==='client'?'client':'business-admin')
    await assert.rejects(jsonRequest(https,{...diagnostic,headers:{...diagnostic.headers,authorization:'Bearer invalid'}}),/403/)
    await assert.rejects(jsonRequest(https,{...diagnostic,port:p.peers[0].candidate_port}),/403/,
      'candidate port never accepts ordinary application diagnostics')
    for(const extra of [{'x-communication-challenge':randomUUID()},{'x-communication-digest':p.digest}])
      await assert.rejects(jsonRequest(https,{...diagnostic,headers:{...diagnostic.headers,...extra}}),/403/,
        'partial challenge headers cannot fall back to ordinary diagnostics')
    await assert.rejects(jsonRequest(https,{...diagnostic,...tlsOptions(p.peers[0],identity(certs.stranger,file('data-ca.pem')))}),/403/,
      'a CA trusted but unregistered identity cannot diagnose the application')
    appProbeResponses[dst]={status:401,body:{code:'real_backend_rejection'}}
    await assert.rejects(jsonRequest(https,diagnostic),/401/,'actual application failure status is preserved')
    appProbeResponses[dst]={body:{code:'ok',data:{service:'wrong-service',protocol:'mtls-proxy-v1'}}}
    assert.equal((await jsonRequest(https,diagnostic)).data.service,'wrong-service','the node cannot invent the expected application identity')
    delete appProbeResponses[dst]
    await transports[dst].updateAdmissions([])
    await assert.rejects(jsonRequest(https,diagnostic),/503/,'ordinary diagnostics require active admission')
    await transports[dst].updateAdmissions(admissions)
    const apiPath=dst==='client'?'/internal/v1/business-admin/products?limit=1':'/internal/v1/case-events'
    const requestHeaders={authorization:'Bearer '+secrets[direction],'x-review-actor':'delegated','idempotency-key':'id-1','x-forwarded-for':'untrusted',
      'x-xyuno-peer-node':'forged'}
    const ok=await jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:apiPath,method:'POST',headers:requestHeaders},{test:true})
    assert.deepEqual(ok,{received:true})
    const call=businessCalls.at(-1)
    // The receiver replaces any caller-supplied identity with the verified mTLS peer.
    assert.equal(call.headers['x-xyuno-peer-node'],src)
    assert.equal(call.service,dst);assert.equal(call.body,'{"test":true}');assert.equal(call.url,apiPath)
    assert.equal(call.headers['x-review-actor'],'delegated');assert.equal(call.headers['idempotency-key'],'id-1');assert.equal(call.headers['x-forwarded-for'],undefined)
    if(dst==='client') {
      for(const path of ['/internal/v1/taxonomy','/internal/v1/taxonomy/snapshot'])
        await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path,method:'GET',headers:requestHeaders}),/404/)
    }
    if(dst==='business') {
      for(const path of ['/internal/v1/taxonomy','/internal/v1/taxonomy/snapshot']) {
        const request={host:'127.0.0.1',port:ports[src][direction],path:path+'?revision=1',method:'GET',headers:requestHeaders}
        assert.deepEqual(await jsonRequest(http,request),{received:true})
        assert.equal(businessCalls.at(-1).url,path+'?revision=1')
        assert.equal(businessCalls.at(-1).headers['x-xyuno-peer-node'],'client')
        await assert.rejects(jsonRequest(http,{...request,method:'POST'}),/404/)
      }
      for(const path of ['/internal/v1/taxonomy/extra','/internal/v1/taxonomy/snapshot/extra','/internal/v1/taxonomy-other'])
        await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path,method:'GET',headers:requestHeaders}),/404/)
    }
    // Account summaries use the same client-to-business direction; other internal paths stay closed.
    if(dst==='business') {
      const entities=await jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/ingest/entities',method:'POST',headers:requestHeaders},{items:[]})
      assert.deepEqual(entities,{received:true});assert.equal(businessCalls.at(-1).url,'/internal/v1/ingest/entities')
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/ingest/events',method:'POST',headers:requestHeaders},{}),/404/)
      // Client may read a case's review outcome back; only GET on that path is open.
      const outcome=await jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/case-results/review/case-1?attempt_id=a1',method:'GET',headers:requestHeaders})
      assert.deepEqual(outcome,{received:true});assert.equal(businessCalls.at(-1).url,'/internal/v1/case-results/review/case-1?attempt_id=a1')
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/case-results/review/case-1',method:'POST',headers:requestHeaders},{}),/404/)
      const caseBatch='/internal/v1/generation-reviews/case-results'
      const batch={tenant_id:'tenant-a',ids:['gen_'+'a'.repeat(64)]}
      assert.deepEqual(await jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:caseBatch,method:'POST',headers:requestHeaders},batch),{received:true})
      assert.equal(businessCalls.at(-1).url,caseBatch)
      assert.equal(businessCalls.at(-1).headers['x-xyuno-peer-node'],src)
      assert.deepEqual(JSON.parse(businessCalls.at(-1).body),batch)
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:caseBatch,method:'GET',headers:requestHeaders}),/404/)
      const blocked='/internal/v1/inference-moderation/blocked'
      const receipt={operation_id:'synthetic',failure_reason:'moderation_blocked'}
      assert.deepEqual(await jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:blocked,method:'POST',headers:requestHeaders},receipt),{received:true})
      assert.equal(businessCalls.at(-1).url,blocked)
      assert.equal(businessCalls.at(-1).headers['x-xyuno-peer-node'],src)
      assert.deepEqual(JSON.parse(businessCalls.at(-1).body),receipt)
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:blocked,method:'GET',headers:requestHeaders}),/404/)
      const notifications='/internal/v1/generation-reviews/result-notifications'
      assert.deepEqual(await jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:notifications,method:'POST',headers:requestHeaders},
        {tenant_id:'tenant-a',node_id:'node-a',request:{ids:['review-a'],acknowledge:[]}}),{received:true})
      assert.equal(businessCalls.at(-1).url,notifications)
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:notifications,method:'GET',headers:requestHeaders}),/404/)
      assert.deepEqual(await jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/ingest/settings',method:'GET',headers:requestHeaders}),{received:true})
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/ingest/settings',method:'POST',headers:requestHeaders},{}),/404/)
      const metrics='/internal/v1/ingest/metrics',checkpoints='/internal/v1/ingest/checkpoints'
      assert.deepEqual(await jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:metrics,method:'POST',headers:requestHeaders},{items:[]}),{received:true})
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:metrics,method:'GET',headers:requestHeaders}),/404/)
      // A known path that is not authorized is refused with 403 on the sending node, before anything is forwarded.
      const before=businessCalls.length
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:checkpoints,method:'POST',headers:requestHeaders},{items:[]}),/403/)
      assert.equal(businessCalls.length,before)
      // The receiving node enforces the same rules when a request reaches it directly over mTLS.
      const target=p.peers[0]
      await assert.rejects(jsonRequest(https,{...tlsOptions(target,p.material),path:checkpoints,method:'POST',headers:requestHeaders},{items:[]}),/403/)
      assert.equal(businessCalls.length,before)
      await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/case-results/review',method:'GET',headers:requestHeaders}),/404/)
    }
    const target=p.peers[0]
    const wire={method:'POST',path:apiPath,headers:requestHeaders}
    await assert.rejects(jsonRequest(https,{...tlsOptions(target,p.material,target.candidate_port),...wire}),/404/)
    const direct=await jsonRequest(https,{...tlsOptions(target,p.material),...wire},{direct:true})
    assert.deepEqual(direct,{received:true});assert.equal(businessCalls.at(-1).headers['x-xyuno-peer-node'],src)
    await assert.rejects(jsonRequest(https,{...tlsOptions(target,identity(certs.stranger,file('data-ca.pem'))),...wire}),/403/)
    await assert.rejects(jsonRequest(https,{...tlsOptions({...target,servername:'wrong.test'},p.material),...wire}),/Hostname/)
    await assert.rejects(jsonRequest(https,{...tlsOptions({...target,fingerprint:'0'.repeat(64)},p.material),...wire}),/unregistered/)
    await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[src][direction],path:'/internal/v1/service-connection-agent/commands',method:'GET'}),/404/)
    await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports[dst][direction],...wire}))
    assert.equal((await controllers[src].execute(command(src,direction,'prepare',{epoch:0}))).outcome,'failed')
  }
  await assert.rejects(jsonRequest(http,{host:'127.0.0.1',port:ports.business[directions[0]],method:'POST',path:'/internal/v1/business-admin/products',
    headers:{authorization:'Bearer '+secrets[directions[0]],'x-test-drop':'yes'}}),e=>e.code==='ECONNRESET')
  const upload=http.request({host:'127.0.0.1',port:ports.business[directions[0]],method:'POST',
    path:'/internal/v1/business-admin/products',headers:{authorization:'Bearer '+secrets[directions[0]],'x-test-stream':'1'}})
  const streamed=new Promise((resolve,reject)=>{
    upload.once('error',reject)
    upload.once('response',res=>{
      const chunks=[]
      res.on('data',chunk=>{chunks.push(chunk);firstDownload.resolve()})
      res.on('end',()=>resolve(Buffer.concat(chunks).toString()))
    })
  })
  // Neither hop can buffer until EOF. The application and caller both see partial bodies.
  upload.write(Buffer.alloc(65536));await firstUpload.promise
  upload.end('last');await firstDownload.promise
  finishDownload.resolve();assert.equal(await streamed,'firstsecond')
  // A newer candidate reuses the same probe port. The live selector is unchanged.
  const samePortDirection=directions[0]
  const newer={...profiles[samePortDirection],profile_id:'renewed-candidate'}
  const newerDigest=digest(newer)
  for(const node of ['client','business']) {
    configs[node].profiles[newer.profile_id]={...configs[node].profiles[samePortDirection],profile:newer}
    const checked=await controllers[node].execute(command(node,samePortDirection,'check',
      {profile_id:newer.profile_id,digest:newerDigest,epoch:1,revision:2}))
    assert.equal(checked.outcome,'ok')
    assert.equal(checked.observed_revision,1)
  }
  const retired=await controllers.business.execute(command('business',samePortDirection,'check',{epoch:1}))
  assert.equal(retired.outcome,'failed')
  await transports.client.discardCandidate(samePortDirection,newer.profile_id)
  assert.equal(transports.client.candidates.size,0)
  // Real independent management TLS socket authenticates the enrolled agent and receives its report.
  const ctl=command('business',directions[0],'reconcile')
  let posted
  const server=https.createServer({...identity(certs.control,file('control-ca.pem')),requestCert:true,rejectUnauthorized:true},async(req,res)=>{
    assert.equal(req.socket.getPeerCertificate().fingerprint256.replaceAll(':','').toLowerCase(),fingerprints['business-agent'])
    if(req.url.endsWith('/commands')) res.end(JSON.stringify({commands:[ctl],admissions:directions.map(direction=>({direction,revision:1,digest:digest(profiles[direction])}))}))
    else {
      const chunks=[];for await(const chunk of req)chunks.push(chunk)
      posted=JSON.parse(Buffer.concat(chunks));res.end('{"accepted":true}')
    }
  })
  t.after(()=>server.close())
  configs.business.control={address:'127.0.0.1',servername:'control.test',fingerprint:fingerprints.control,port:await serve(server),
    ...certs['business-agent'],ca:file('control-ca.pem')}
  await new Channel(configs.business).poll(controllers.business)
  assert.equal(posted.command_id,ctl.command_id);assert.equal(posted.observed_revision,1)
  assert.ok(transports.business.ready(directions[0]))
  await transports.business.updateAdmissions([])
  assert.equal(transports.business.ready(directions[0]),false)
  const oldReceipt=await controllers.client.execute(activateCommand)
  await transports.client.close()
  const tr=transports.client=new Transport(configs.client);await tr.start()
  const recovered=controllers.client=new Controller(configs.client,tr)
  assert.deepEqual(await recovered.execute(activateCommand),oldReceipt)
  assert.equal(tr.observe(directions[0]).revision,1)
  assert.equal(tr.ready(directions[0]),false)
  // Recreate the durable intent at the crash boundary; a duplicate activation can only return unknown.
  const slot=recovered.state.slots[activateCommand.direction]
  const lost=command('client',activateCommand.direction,'activate')
  slot.intent=lost.command_id
  recovered.save()
  await tr.close()
  const restarted=transports.client=new Transport(configs.client);await restarted.start()
  const afterCrash=new Controller(configs.client,restarted)
  const checked=await afterCrash.execute(command('client',activateCommand.direction,'reconcile'))
  assert.equal(checked.outcome,'ok');assert.equal(checked.observed_revision,1)
  const delayed=await afterCrash.execute(lost)
  assert.equal(delayed.outcome,'unknown')
  assert.ok(delayed.sequence < checked.sequence)
  // The generation batch, notification exchange and guardrail receipt reach the application with the established calls.
  assert.equal(businessCalls.length,13)
  const drifted=structuredClone(configs.business)
  drifted.credentials_by_direction[directions[0]]['shared-catalog-v1']=file(directions[1])
  assert.throws(()=>new Controller(drifted,transports.business),/installed material differs from confirmed selection/,
    'recovery refuses a direction credential changed under a confirmed profile')
})
