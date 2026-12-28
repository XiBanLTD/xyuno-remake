import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {randomUUID,X509Certificate} from 'node:crypto'
import {Controller} from './controller.mjs'
import {Transport,jsonRequest} from './transport.mjs'
import {digest} from './config.mjs'
import {createPKI,serve,freePort} from './test-fixtures.mjs'
import {taxonomyReader, taxonomySnapshotReader} from '../xinyuzhou-api/src/infrastructure/taxonomy/http.ts'
import {serviceApiRules} from '../../packages/xinyuzhou-service-rules/src/service-apis.ts'

const scenarios = [
  {
    name:'taxonomy GET', direction:'client-to-business', caller:'client', receiver:'business',
    routes:[
      {id:'c2b.taxonomy.read',path:'/internal/v1/taxonomy',method:'GET'},
      {id:'c2b.taxonomy.snapshot',path:'/internal/v1/taxonomy/snapshot',method:'GET'},
    ],
  },
  {
    name:'guardrail', direction:'client-to-business', caller:'client', receiver:'business',
    routes:[
      {id:'c2b.guardrails.check',path:'/internal/v1/inference-moderation',method:'POST'},
      {id:'c2b.guardrails.blocked',path:'/internal/v1/inference-moderation/blocked',method:'POST'},
      {id:'c2b.guardrails.unavailable',path:'/internal/v1/inference-moderation/unavailable',method:'POST'},
      {id:'c2b.guardrails.policy',path:'/internal/v1/guardrail-policies/sample',method:'GET'},
    ],
  },
]
for(const {name,direction,caller,receiver,routes} of scenarios)
test(name+' authorization is revoked and restored on both real mTLS nodes',{timeout:15000},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'xyuno-taxonomy-'))
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}))
  const {file,certs,issue}=createPKI(temp)
  const pins={business:issue('business','data-ca'),client:issue('client','data-ca')}
  const token=randomUUID()
  fs.writeFileSync(file('token'),token,{mode:0o600})
  let calls=0
  const application=http.createServer((req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+token)
    if(req.url==='/internal/v1/communication-check') {
      res.end(JSON.stringify({code:'ok',data:{service:receiver==='business'?'business-admin':'client',protocol:'mtls-proxy-v1'}}));return
    }
    assert.equal(req.headers['x-xyuno-peer-node'],caller)
    calls++
    const url=new URL(req.url,'http://localhost')
    if(url.pathname==='/internal/v1/taxonomy' || url.pathname==='/internal/v1/taxonomy/snapshot') {
      res.end(JSON.stringify({code:'ok',data:{items:[{slug:'fixture',...(url.pathname.endsWith('/snapshot')&&{aliases:['legacy']})}]}}))
      return
    }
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
  const ports={business:await freePort(),client:await freePort(),candidate:await freePort()}
  const base={environment:'test',direction,profile_id:'editable-profile',label:'Initial',client_names:{client:'展示名称不决定身份'},endpoint_refs:[receiver==='client'?'client-endpoint-v1':'admin-endpoint-v1'],timeout_profile_ref:'probe-v1',
    bindings:['business','client'].map(node_id=>{
      const certificate=new X509Certificate(fs.readFileSync(certs[node_id].cert))
      return {node_id,role:node_id===caller?'caller':'receiver',certificate_ref:node_id+'-v1',trust_ref:'ca-v1',credential_ref:'token-v1',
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
  let previous
  for(const revision of [1,2,3]) {
    const allowed=revision===2?[]:routes.map(route=>route.id)
    const rules=serviceApiRules(direction,allowed)
    const profile={...base,api_authorization:{rules}}
    for(const action of ['check','prepare','activate']) for(const node of [receiver,caller]) {
      const result=await controllers[node].execute({command_id:randomUUID(),node_id:node,environment:'test',direction,
        connection_id:'taxonomy',operation_id:'taxonomy-'+revision,epoch:revision,revision,action,profile_id:profile.profile_id,
        profile,digest:digest(profile),mode:'candidate',expected_revision:previous?revision-1:null,expected_digest:previous?digest(previous):null})
      assert.equal(result.outcome,'ok',action+' '+node+' '+revision)
    }
    for(const node of ['client','business']) await transports[node].updateAdmissions([{direction,revision,digest:digest(profile)}])
    const before=calls
    for(const {path,method} of routes) {
      const request={host:'127.0.0.1',port:ports[caller],path:path+'?revision='+revision,method,headers:{authorization:'Bearer '+token}}
      if(revision===2) await assert.rejects(jsonRequest(http,request),/403/)
      else {
        const body=await jsonRequest(http,request)
        assert.deepEqual(body,path.startsWith('/internal/v1/taxonomy')?
          {code:'ok',data:{items:[{slug:'fixture',...(path.endsWith('/snapshot')&&{aliases:['legacy']})}]}}:{accepted:true})
      }
      await assert.rejects(jsonRequest(http,{...request,method:method==='GET'?'POST':'GET'}),/404/)
      await assert.rejects(jsonRequest(http,{...request,path:path+'/extra'}),/404/)
    }
    assert.equal(calls-before,revision===2?0:routes.length,'revoked APIs and unrelated paths never reach the application')
    if(name==='taxonomy GET') {
      const peer={origin:'http://127.0.0.1:'+ports[caller],token}
      const options=()=>taxonomyReader(peer)(new URLSearchParams('scope=character&surface=create&kind=category'))
      const snapshot=taxonomySnapshotReader(peer)
      if(revision===2) {
        await assert.rejects(options(),{code:'taxonomy_unavailable'})
        await assert.rejects(snapshot(),{code:'taxonomy_unavailable'})
      } else {
        assert.deepEqual(await options(),{items:[{slug:'fixture'}]})
        assert.deepEqual(await snapshot(),[{slug:'fixture',aliases:['legacy']}])
      }
    }
    previous=profile
  }
})
