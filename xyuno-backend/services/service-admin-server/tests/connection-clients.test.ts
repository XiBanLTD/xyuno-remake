import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { PgConnections } from '../src/data/service-connections.js';
import { ServiceConnections } from '../src/business/service-connections.js';
import { ConnectionOnboarding } from '../src/business/connection-onboarding.js';
import { ConnectionClients } from '../src/business/connection-clients.js';
import { validateCatalog } from '../src/business/connection-profiles.js';
import type { Connection } from '../src/ports/service-connections.js';
import type { ConnectionOnboardingAdapter } from '../src/ports/connection-onboarding.js';

test('Client facade persists real endpoint configuration, two identities, original request results and cross-process control enrollment', async(t)=>{
  const postgres=temporaryPostgres(),pool=new pg.Pool(postgres.config); t.after(async()=>{await pool.end();postgres.close();});
  await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('op','superadmin',0)");
  for(const file of ['006-service-connections.sql','007-service-connection-assets.sql','008-service-connection-agent-identity.sql','009-service-connection-authorizations.sql']) await pool.query(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
  const repository=new PgConnections(pool);
  const adapter=(character:string):ConnectionOnboardingAdapter=>({
    capabilities:()=>({diagnostics:true,certificate_issuing:true,certificate_import:true,allow_loopback:false}),
    validateTarget:(v)=>v,
    diagnose:async()=>({layers:Object.fromEntries(['icmp','tcp','tls','application'].map(k=>[k,{status:k==='tcp'?'passed':'unavailable',code:k,message:k}])) as Awaited<ReturnType<ConnectionOnboardingAdapter['diagnose']>>['layers']}),
    certificate:async()=>({certificate_pem:'PUBLIC CERTIFICATE',chain_pem:'PUBLIC CHAIN',ca_pem:'PUBLIC CA',certificate_ref:'certificate-'+character,trust_ref:'ca-'+character,public_key_fingerprint:character.repeat(64),certificate:{issuer:'test',serial:character,fingerprint256:character.repeat(64),not_before:'2026-01-01T00:00:00.000Z',not_after:'2028-01-01T00:00:00.000Z',revoked:false}})
  });
  const data=new ConnectionOnboarding(repository,adapter('a')),control=new ConnectionOnboarding(repository,adapter('b'));
  const create=()=>{const service=new ServiceConnections(validateCatalog({nodes:[],profiles:[]}),repository,{},data);service.clientFacade=new ConnectionClients(repository,service,data,control,'default','bootstrap-service-v1',{control:{address:'192.0.2.1',port:18446,servername:'xyuno-control',fingerprint:'c'.repeat(64)}});return service;};
  const service=create(),clients=service.clientFacade!;
  const key=randomUUID(),body={address:'10.0.0.10',description:'内部子服务器',port:18443,connect_timeout_ms:2300,request_timeout_ms:17000};
  const client=await clients.write('op',[],body,key) as Record<string,unknown>;
  assert.equal(client.address,body.address);assert.equal(client.connect_timeout_ms,2300);
  assert.deepEqual(await clients.write('op',[],body,key),JSON.parse(JSON.stringify(client)));
  await assert.rejects(clients.write('op',[],{...body,address:'10.0.0.11'},key),{code:'IDEMPOTENCY_CONFLICT'});
  const id=String(client.id);
  const diagnosed=await clients.write('op',[id,'diagnostics'],{},randomUUID()) as Record<string,unknown>;
  assert.equal((diagnosed.diagnostics as {layers:{tcp:{status:string}}}[])[0]!.layers.tcp.status,'passed');
  const pem='-----BEGIN CERTIFICATE REQUEST-----\nPUBLIC CSR\n-----END CERTIFICATE REQUEST-----';
  for(const purpose of ['data','control']) await clients.write('op',[id,'certificates'],{action:'issue',purpose,pem},randomUUID());
  assert.equal((await create().authenticateAgent('b'.repeat(64)))?.node_id,client.node_id);
  const saved=await clients.read('op',[id],new URLSearchParams(),undefined) as Record<string,unknown>;
  assert.equal((saved.certificates as unknown[]).length,2);
  const installation=async()=>(await clients.read('op',[id],new URLSearchParams(),undefined) as {installation:{ready:boolean;observed_at:string|null;verification:string;data_plane_verified:boolean}}).installation;
  assert.equal((await installation()).ready,false,'downloading or registering public materials never proves a running node');
  await repository.transaction(tx=>tx.heartbeat(String(client.node_id),'c'.repeat(64)));
  assert.equal((await installation()).ready,false,'fresh heartbeat from an old control certificate cannot complete this step');
  await repository.transaction(tx=>tx.heartbeat(String(client.node_id),'b'.repeat(64)));
  const connected=await installation();
  assert.equal(connected.ready,true);assert.equal(connected.verification,'current-control-identity');assert.equal(connected.data_plane_verified,false);
  await pool.query("UPDATE platform.service_connection_agents SET seen_at=now()-interval '31 seconds' WHERE node_id=$1",[client.node_id]);
  assert.equal((await installation()).ready,false,'stale control evidence is not ready');
  await repository.transaction(tx=>tx.heartbeat(String(client.node_id),'b'.repeat(64)));
  const storedBefore=await repository.transaction((tx)=>tx.asset(id));
  await clients.read('op',[id],new URLSearchParams(),undefined);
  assert.deepEqual(await repository.transaction((tx)=>tx.asset(id)),storedBefore,'read projection never writes stale Client state');
  const version=Number(saved.control_version);
  const updates=await Promise.allSettled([
    clients.write('op',[id],{control_version:version,description:'更新甲'},randomUUID()),
    clients.write('op',[id],{control_version:version,description:'更新乙'},randomUUID())
  ]);
  assert.equal(updates.filter((v)=>v.status==='fulfilled').length,1,'CAS reservation permits only one concurrent editor');
  const bundle=await clients.download(id);assert.ok(bundle.content.includes('17000'));assert.ok(!bundle.content.includes('PRIVATE KEY'));
  const scripts=JSON.parse(bundle.content);
  execFileSync('/bin/sh',['-n'],{input:scripts.configure_sh});
  execFileSync('/bin/sh',['-n'],{input:scripts.generate_csr_sh});
  const cert=(saved.certificates as {id:string}[])[0]!;
  assert.ok((await data.download(cert.id,'certificate')).filename.endsWith('.pem'));
  const lostCertificateKey=randomUUID();
  await data.write('op','certificate',{environment:'default',node_id:client.node_id,address:body.address,servername:'xyuno-client',action:'issue',pem,reason:'隔离恢复验证'},lostCertificateKey+'-data');
  await repository.transaction(async(tx)=>{
    const a=(await tx.asset(id))!;a.state.active_request={key:lostCertificateKey,kind:'certificate'};await tx.saveAsset(a);
    await tx.record('op','default','client-certificate',lostCertificateKey,{fingerprint:'lost-certificate',response:{id,status:'unknown'}});
  });
  const recoveredCertificate=await clients.read('op',['requests','lookup'],new URLSearchParams({kind:'certificate'}),lostCertificateKey) as Record<string,unknown>;
  assert.equal(recoveredCertificate.id,id);
  assert.equal((await repository.transaction(tx=>tx.asset(id)))!.state.active_request,undefined,'lost parent completes from original certificate asset without signing again');
  const testKey=randomUUID();
  const pending=await clients.write('op',[id,'tests'],{},testKey) as Record<string,unknown>;
  assert.equal(pending.status,'pending_identity');
  assert.deepEqual(await clients.write('op',[id,'tests'],{},testKey),JSON.parse(JSON.stringify(pending)));
  await assert.rejects(clients.write('op',[id,'certificates'],{action:'issue',pem:'-----BEGIN PRIVATE KEY-----'},randomUUID()).then((r)=>{if((r as {status:string}).status==='failed')throw Object.assign(Error(),{code:'PRIVATE_REJECTED'});}),{code:'PRIVATE_REJECTED'});
  const lostTest=randomUUID(),children:Record<string,unknown>[]=[];
  for(const direction of ['business-to-client','client-to-business'] as const){
    const cid=randomUUID(),oid=randomUUID(),childkey=randomUUID();children.push({direction,connection_id:cid,request_key:childkey});
    const c:Connection={id:cid,name:'recovery',description:'',environment:'default',direction,control_version:1,desired_revision:null,last_converged_revision:null,active_operation_id:null,next_revision:1,epoch:0,revisions:[],audit:[],operations:[{operation_id:oid,kind:'test',revision:1,epoch:0,version:1,status:'passed',nodes:[],created_by:'op',authorized_by:'op',created_at:new Date().toISOString(),test_expires_at:null,activation_started:false,valid_until:null}]};
    await repository.transaction(async(tx)=>{await tx.save(c);await tx.record('op','default','test',childkey,{fingerprint:'child',response:{operation_id:oid}});});
  }
  await repository.transaction(async(tx)=>{const a=(await tx.asset(id))!;a.state.active_request={key:lostTest,kind:'test'};a.state.runs=[{kind:'test',request_key:lostTest,children}];await tx.saveAsset(a);await tx.record('op','default','client-test',lostTest,{fingerprint:'lost-test',response:{id,status:'unknown'}});});
  const recoveredTest=await clients.read('op',['requests','lookup'],new URLSearchParams({kind:'test'}),lostTest) as Record<string,unknown>;
  assert.equal(recoveredTest.request_status,'recovered');assert.equal((recoveredTest.links as unknown[]).length,2);
  assert.equal((await repository.transaction(tx=>tx.asset(id)))!.state.active_request,undefined);
});
