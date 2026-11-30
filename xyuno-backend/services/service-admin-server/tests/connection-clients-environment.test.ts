import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {PgConnections} from '../src/data/service-connections.js';
import {ConnectionClients} from '../src/business/connection-clients.js';
import {ConnectionOnboarding} from '../src/business/connection-onboarding.js';
import {ServiceConnections} from '../src/business/service-connections.js';
import {validateCatalog} from '../src/business/connection-profiles.js';
import type {Connection} from '../src/ports/service-connections.js';
import type {ConnectionOnboardingAdapter} from '../src/ports/connection-onboarding.js';

async function fixture(t:test.TestContext){
 const postgres=temporaryPostgres(),pool=new pg.Pool(postgres.config);
 t.after(async()=>{await pool.end();postgres.close();});
 await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('op','superadmin',0)");
 for(const file of ['006-service-connections.sql','007-service-connection-assets.sql','008-service-connection-agent-identity.sql','009-service-connection-authorizations.sql'])
  await pool.query(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
 const repository=new PgConnections(pool);
 const adapter=(character:string):ConnectionOnboardingAdapter=>({
  capabilities:()=>({diagnostics:true,certificate_issuing:true,certificate_import:true,allow_loopback:false}),validateTarget:v=>v,
  diagnose:async()=>{throw Error('unexpected diagnostic');},
  certificate:async()=>({certificate_pem:'PUBLIC',chain_pem:'CHAIN',ca_pem:'CA',certificate_ref:'certificate-'+character,trust_ref:'trust-'+character,
   public_key_fingerprint:character.repeat(64),certificate:{issuer:'test',serial:character,fingerprint256:character.repeat(64),
   not_before:'2026-01-01T00:00:00Z',not_after:'2028-01-01T00:00:00Z',revoked:false}}),
 });
 return {repository,data:new ConnectionOnboarding(repository,adapter('a')),control:new ConnectionOnboarding(repository,adapter('b'))};
}

test('Client facade keeps list, get, writes and downloads in its configured environment; peer aggregation excludes other databases',async t=>{
 const {repository,data,control}=await fixture(t);
 const configs:Record<string,unknown>[]=[];const writes:{path:string[];body:Record<string,unknown>}[]=[];
 const stored=new Map<string,Record<string,unknown>>();
 const connections={
  read:async(_actor:string,path:string[],query:URLSearchParams)=>{
   if(path[0]==='catalog')return {current_admin:{node_id:'admin-remake',bindings:[]}};
   if(!path.length){assert.equal(query.get('environment'),'remake50');return {items:[]};}
   return stored.get(path[0])!;
  },
  write:async(_actor:string,path:string[],body:Record<string,unknown>)=>{
   writes.push({path,body});
   if(!path.length){
    const id=randomUUID();configs.push(body.client_config as Record<string,unknown>);
    const value={id,control_version:1,revisions:[{revision:1}],operations:[],status:'passed'};stored.set(id,value);return value;
   }
   const value=stored.get(path[0])!;
   const operation={operation_id:randomUUID(),status:path[1]==='activations'?'converged':'passed'};
   (value.operations as unknown[]).push(operation);return operation;
  },
 } as unknown as ServiceConnections;
 const bootstrap={control:{address:'192.0.2.1',port:18446,servername:'control.test',fingerprint:'c'.repeat(64)}};
 const formal=new ConnectionClients(repository,connections,data,control,'remake50','bootstrap-service-v1',bootstrap);
 const legacy=new ConnectionClients(repository,connections,data,control,'qa50','bootstrap-service-v1',bootstrap);
 const current=await formal.write('op',[],{address:'192.0.2.10',description:'正式 Client'},randomUUID()) as {id:string;node_id:string};
 const other=await legacy.write('op',[],{address:'192.0.2.20',description:'另一数据库 Gin'},randomUUID()) as {id:string;node_id:string};
 const list=await formal.read('op',[],new URLSearchParams(),undefined) as {items:{id:string}[];total:number};
 assert.deepEqual(list.items.map(row=>row.id),[current.id]);assert.equal(list.total,1);
 const oldList=await legacy.read('op',[],new URLSearchParams(),undefined) as {items:{id:string}[]};assert.deepEqual(oldList.items.map(row=>row.id),[other.id]);
 for(const action of [()=>formal.read('op',[other.id],new URLSearchParams(),undefined),
  ()=>formal.write('op',[other.id],{control_version:1,description:'不得跨环境修改'},randomUUID()),
  ()=>formal.write('op',[other.id,'tests'],{},randomUUID()),
  ()=>formal.download(other.id),()=>formal.generatedDownload('op',other.id,'foreign-delivery')])await assert.rejects(action,{code:'NOT_FOUND'});
 const unchanged=await repository.transaction(tx=>tx.asset(other.id));assert.equal(unchanged!.state.description,'另一数据库 Gin');
 assert.equal(unchanged!.state.active_request,undefined);
 // The foreign Client deliberately has no certificates or heartbeat. It must not block formal test/activation.
 const pem='-----BEGIN CERTIFICATE REQUEST-----\nPUBLIC CSR\n-----END CERTIFICATE REQUEST-----';
 for(const purpose of ['data','control'])await formal.write('op',[current.id,'certificates'],{purpose,action:'issue',pem},randomUUID());
 await repository.transaction(tx=>tx.heartbeat(current.node_id,'b'.repeat(64)));
 const tested=await formal.write('op',[current.id,'tests'],{},randomUUID()) as {status:string;readiness_error?:string};
 assert.equal(tested.readiness_error,undefined);assert.notEqual(tested.status,'pending_identity');
 assert.equal(configs.length,2);
 for(const config of configs){
  assert.equal(config.environment,'remake50');
  assert.deepEqual((config.clients as {node_id:string}[]).map(peer=>peer.node_id),[current.node_id]);
  assert.deepEqual((config.endpoints as {node_id:string}[]).map(peer=>peer.node_id),[current.node_id]);
  assert.ok(!JSON.stringify(config).includes(other.node_id));
 }
 const activated=await formal.write('op',[current.id,'activations'],{},randomUUID()) as {status:string;readiness_error?:string};
 assert.equal(activated.readiness_error,undefined);assert.equal(writes.filter(write=>write.path[1]==='activations').length,2);
 const bundle=await formal.download(current.id);assert.equal(JSON.parse(bundle.content).config_template.environment,'remake50');
});

test('catalog fixes current Admin to configured node and environment while retained qa50 identity can still authenticate and poll',async t=>{
 const {repository}=await fixture(t);
 const catalog=validateCatalog({
  nodes:[{node_id:'admin-remake',environment:'remake50',fingerprint256:'c'.repeat(64)},
   {node_id:'admin-old',environment:'qa50',fingerprint256:'d'.repeat(64)},
   {node_id:'gin-old',environment:'qa50',fingerprint256:'e'.repeat(64)}],profiles:[],
  assets:{endpoints:[],timeouts:[],bindings:[
   {environment:'qa50',direction:'business-to-client',node_id:'admin-old',role:'caller',certificate_ref:'old-cert',trust_ref:'old-trust',credential_ref:'old-service'},
   {environment:'remake50',direction:'business-to-client',node_id:'admin-remake',role:'caller',certificate_ref:'new-cert',trust_ref:'new-trust',credential_ref:'new-service'},
   {environment:'remake50',direction:'client-to-business',node_id:'admin-remake',role:'receiver',certificate_ref:'new-cert',trust_ref:'new-trust',credential_ref:'new-service'},
  ]},
 });
 const service=new ServiceConnections(catalog,repository,{nodeId:'admin-remake',environment:'remake50'});
 const result=await service.read('op',['catalog'],new URLSearchParams(),undefined) as {current_admin:{node_id:string;bindings:{environment:string}[]};nodes:{node_id:string}[]};
 assert.equal(result.current_admin.node_id,'admin-remake');assert.equal(result.current_admin.bindings.length,2);
 assert.ok(result.current_admin.bindings.every(binding=>binding.environment==='remake50'));
 assert.ok(result.nodes.some(node=>node.node_id==='gin-old'));
 assert.equal((await service.authenticateAgent('e'.repeat(64)))?.environment,'qa50');
 assert.deepEqual(await service.commands('gin-old','e'.repeat(64)),{commands:[],admissions:[]});
 assert.equal((await repository.transaction(tx=>tx.agent('gin-old')))?.control_fingerprint256,'e'.repeat(64));
 const wrongScope=new ServiceConnections(catalog,repository,{nodeId:'admin-remake',environment:'qa50'});
 const mismatched=await wrongScope.read('op',['catalog'],new URLSearchParams(),undefined) as {current_admin:{bindings:unknown[]}|null};
 assert.equal(mismatched.current_admin?.bindings.length??0,0,'never borrow Admin materials from another environment');
});

test('registry preserves proven foreign credentials and never assigns formal credentials to an unproven foreign data binding',async t=>{
 const {repository,data,control}=await fixture(t);
 const service=new ServiceConnections(validateCatalog({nodes:[],profiles:[]}),repository,{environment:'remake50'});
 const formal=new ConnectionClients(repository,service,data,control,'remake50','formal-ref');service.clientFacade=formal;
 const oldFacade=new ConnectionClients(repository,service,data,control,'qa50','qa-ref');
 const unknownFacade=new ConnectionClients(repository,service,data,control,'unknown-env','unknown-ref');
 const create=async(facade:ConnectionClients,address:string)=>await facade.write('op',[],{address},randomUUID()) as {id:string;node_id:string};
 const current=await create(formal,'192.0.2.10'),old=await create(oldFacade,'192.0.2.20'),unknown=await create(unknownFacade,'192.0.2.30');
 assert.equal((await repository.transaction(tx=>tx.asset(current.id)))!.state.credential_ref,'formal-ref');
 const seed=async(client:{id:string;node_id:string},environment:string,character:string)=>{
  await repository.transaction(async tx=>{
   const asset=(await tx.asset(client.id))!;
   if(environment!=='remake50')delete asset.state.credential_ref;
   for(const purpose of ['data','control']){
    const id=randomUUID(),fingerprint=(purpose==='control'?character:character.toUpperCase()).repeat(64);
    const material={certificate_ref:client.node_id+'-'+purpose,trust_ref:'test-trust',certificate_pem:'PUBLIC',chain_pem:'PUBLIC',ca_pem:'PUBLIC',
     certificate:{issuer:'test',serial:purpose,fingerprint256:fingerprint,not_before:'2026-01-01T00:00:00Z',not_after:'2028-01-01T00:00:00Z',revoked:false}};
    await tx.saveAsset({id,kind:'certificate',environment,node_id:client.node_id,actor:'op',created_at:new Date().toISOString(),state:{status:'complete',result:material}});
    asset.state[purpose+'_certificate_id']=id;
   }
   await tx.saveAsset(asset);
  });
 };
 await seed(current,'remake50','a');await seed(old,'qa50','b');await seed(unknown,'unknown-env','c');
 const createdAt=new Date().toISOString();
 const connection:Connection={id:randomUUID(),name:'qa retained profile',description:'',environment:'qa50',direction:'business-to-client',control_version:1,
  desired_revision:1,last_converged_revision:1,active_operation_id:null,next_revision:2,epoch:0,audit:[],operations:[],revisions:[{
   revision:1,profile_id:'qa-profile',digest:'selected-legacy-profile',source_revision:null,reason:'existing selected snapshot',created_at:createdAt,created_by:'op',
   profile:{environment:'qa50',direction:'business-to-client',profile_id:'qa-profile',label:'qa-profile',endpoint_refs:['qa-endpoint'],timeout_profile_ref:'qa-timeout',
    bindings:[{node_id:old.node_id,role:'receiver',certificate_ref:old.node_id+'-data',trust_ref:'test-trust',credential_ref:'qa-ref'}]},
  }]};
 await repository.transaction(tx=>tx.save(connection));
 await service.syncRegistry();
 const bindings=service.catalog.assets!.bindings;
 assert.equal(bindings.filter(binding=>binding.node_id===old.node_id).length,2);
 assert.ok(bindings.filter(binding=>binding.node_id===old.node_id).every(binding=>binding.credential_ref==='qa-ref'&&binding.environment==='qa50'));
 assert.equal(bindings.filter(binding=>binding.node_id===current.node_id).length,2);
 assert.ok(bindings.filter(binding=>binding.node_id===current.node_id).every(binding=>binding.credential_ref==='formal-ref'));
 assert.ok(!bindings.some(binding=>binding.node_id===unknown.node_id),'no proven old profile means no foreign data-plane binding');
 assert.equal((await service.authenticateAgent('b'.repeat(64)))?.node_id,old.node_id);
 assert.equal((await service.authenticateAgent('c'.repeat(64)))?.node_id,unknown.node_id,'unproven data mapping still retains the control identity');
 const polling=await service.commands(old.node_id,'b'.repeat(64));assert.deepEqual(polling.commands,[]);
 assert.equal((await repository.transaction(tx=>tx.agent(old.node_id)))?.control_fingerprint256,'b'.repeat(64));
});
