/** HTTP acceptance on an explicitly restored local data copy; never a production connector. */
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { createXinyuzhouServer } from '../src/runtime/server.ts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { is, sql } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import * as schemaTables from '../src/data/schema/tables.ts';
import { validateLocalCopyDirectory } from './local-copy-upgrade.ts';

type Case = { method:string; route:string; subject:'existing-data'|'test-data'|'admin'; expectedStatus:number; status?:number; passed:boolean; assertions:string[]; errorCode?:string; failureStage?:'request'|'response-json'|'status'|'database-business'; failure?:'Request failed'|'Response was not JSON'|'Unexpected HTTP status'|'Database/business assertion failed' };
const listen = (server:http.Server) => new Promise<string>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+(server.address() as {port:number}).port));});
export async function checkRestoredDataHttp(config:pg.PoolConfig) {
 const root=validateLocalCopyDirectory(String(config.host||''));
 assert(config.database==='postgres'&&config.user==='postgres'&&Number(config.port)===5432,'Only the marked temporary database is accepted');
 const database=new pg.Client({host:root,port:5432,user:'postgres',database:'postgres',application_name:'xyuno-restored-data-http'});
 const directory=mkdtempSync(join(tmpdir(),'xyuno-restored-http-'));
 const servers:ReturnType<typeof createXinyuzhouServer>[]=[];
 const cases:Case[]=[];let upstream:http.Server|undefined;
 const fetchOriginal=globalThis.fetch; const allowedOrigins=new Set<string>();let blockedExternalRequests=0;
 const identity=new Map<string,{tenant_id:string;user_id:string;application_id:string;token_id:string;scopes:string[]}>();
 let modelCalls=0,storageCalls=0,storageSignCalls=0,upstreamCalls=0;let sampledAccounts=0,sampledWorks=0,sampledConversations=0;
 const ormChecks:{table:string;sampledRows:number;passed:boolean}[]=[];
 try {
  await database.connect();const server=(await database.query("SELECT inet_server_addr() AS address,current_database() AS database,current_setting('data_directory') AS directory")).rows[0];
  assert(server.address===null&&server.database==='postgres'&&realpathSync(server.directory)===realpathSync(join(root,'data')),'Database must be the marked disposable copy');
  await database.query('SET search_path=webapp2,public');
  const orm=drizzle({client:database});
  const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"';
  for(const table of Object.values(schemaTables))if(is(table,PgTable)){
   const meta=getTableConfig(table);const target=(meta.schema||'webapp2')+'.'+meta.name;
   const projection=meta.columns.map(c=>quote(c.name)).join(',');
   const original=(await database.query(`SELECT ${projection} FROM ${quote(meta.schema||'webapp2')}.${quote(meta.name)} ORDER BY ctid LIMIT 3`)).rows;
   const typed=await orm.select().from(table).orderBy(sql`ctid`).limit(3);
   let passed=true;try{assert.deepEqual(typed,original);}catch{passed=false;}
   ormChecks.push({table:target,sampledRows:original.length,passed});
  }
  // Loaded identity fields remain in memory only. Never print SKs, content or account IDs.
  const accounts=(await database.query(`SELECT a.id,a.tenant_id,a.upstream_user_id FROM accounts a
   WHERE a.product_status='active' AND EXISTS(SELECT 1 FROM personal_works w WHERE w.account_id=a.id)
   ORDER BY EXISTS(SELECT 1 FROM conversations c WHERE c.account_id=a.id) DESC,a.id LIMIT 3`)).rows;
  assert(accounts.length>0,'Restored data must include active accounts with owned works');sampledAccounts=accounts.length;
  const addIdentity=(token:string,tenant:string,user:string)=>identity.set(token,{tenant_id:tenant,user_id:user,application_id:'local-copy-app',token_id:'local-copy-'+randomUUID(),scopes:['history:read','history:write','chat:text','chat:voice']});
  accounts.forEach((a,i)=>addIdentity('sk-restored-'+i,a.tenant_id,a.upstream_user_id));
  const testTenant='local-copy-'+randomUUID();addIdentity('sk-local-copy-fixture',testTenant,'local-copy-user');
  upstream=http.createServer((req,res)=>{
   upstreamCalls++;const reply=(value:unknown,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
   const token=(req.headers.authorization||'').slice(7);
   if(req.url==='/api/bootstrap')return token==='mk-root-fixture'?reply({principal:{id:'local-copy-root',role:'superadmin'}}):reply({},401);
   const person=identity.get(token);if(!person)return reply({},401);
   if(req.url==='/gateway/v1/identity')return reply(person);
   if(req.url==='/gateway/v1/configurations')return reply({default:'test',data:[{id:'test',available:true,application_characters:0}]});
   if(req.url==='/gateway/v1/capabilities')return reply({text:true,audio_input:true,audio_output:true});
   if(req.url==='/gateway/v1/webapp/consent')return reply({accepted:true,version:'test'});
   return reply({error:{code:'unmodeled_local_upstream'}},404);
  });
  const upstreamBase=await listen(upstream);allowedOrigins.add(upstreamBase);
  globalThis.fetch=((input:RequestInfo|URL,init?:RequestInit)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(!allowedOrigins.has(url.origin)){blockedExternalRequests++;throw Error('Non-fixture HTTP destination blocked');}
   return fetchOriginal(input,init);
  }) as typeof fetch;
  const credentialFile=join(directory,'fixture.token');writeFileSync(credentialFile,'e'.repeat(64),{mode:0o600});
  const inference={budget:async()=>({budget:12000,promptBudget:10000,inputBudget:2000,applicationCharacters:0}),generate:async()=>{modelCalls++;throw Error('Inference must not execute in restored-data acceptance');},cancel:async()=>{modelCalls++;throw Error('Inference cancellation must not execute');}};
  const storage={put:async()=>{storageCalls++;throw Error('Storage writes blocked');},read:async()=>{storageCalls++;throw Error('Storage reads blocked');},delete:async()=>{storageCalls++;throw Error('Storage deletes blocked');},sign:()=>{storageSignCalls++;return 'https://assets.invalid/local-copy-placeholder';}};
  const bases:Record<string,string>={};
  for(const role of ['client','business-admin'] as const){
   const instance=createXinyuzhouServer({role,schema:'webapp2',config:{postgres:{host:root,port:5432,user:'postgres',database:'postgres'},upstream:upstreamBase,management:upstreamBase,credentialFile,legacyMode:'none',browserSession:{publicOrigin:'http://127.0.0.1'}} as any,inference,assetStorage:storage});
   servers.push(instance);await instance.business.ready;bases[role]=await listen(instance);allowedOrigins.add(bases[role]);
  }
  async function call(method:string,path:string,route:string,subject:Case['subject'],token:string,body?:unknown,status=200,verify?:(value:any)=>void|Promise<void>,key=randomUUID()) {
   const entry:Case={method,route,subject,expectedStatus:status,passed:false,assertions:['HTTP status',...(verify?['database/business equivalence']:[])]};cases.push(entry);
   const base=path.startsWith('/admin/')?bases['business-admin']:bases.client;
   let stage:NonNullable<Case['failureStage']>='request';
   try{
    const response=await fetch(base+path,{method,headers:{Authorization:'Bearer '+token,'Idempotency-Key':key,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});entry.status=response.status;
    stage='response-json';const value=await response.json();if(typeof value?.error?.code==='string'&&/^[a-z_]+$/.test(value.error.code))entry.errorCode=value.error.code;
    stage='status';assert(response.status===status,'Unexpected HTTP status');stage='database-business';if(verify)await verify(value);entry.passed=true;return value;
   }catch{entry.failureStage=stage;entry.failure=({request:'Request failed','response-json':'Response was not JSON',status:'Unexpected HTTP status','database-business':'Database/business assertion failed'} as const)[stage];return undefined;}
  }
  for(const [i,a] of accounts.entries()){
   const token='sk-restored-'+i;
   await call('GET','/api/v1/me','/api/v1/me','existing-data',token,undefined,200,r=>assert(r.account_id===a.id,'Existing identity binds same account'));
   await call('GET','/api/v1/works?limit=10','/api/v1/works','existing-data',token,undefined,200,async r=>{assert(Array.isArray(r.items)&&r.items.length>0,'Existing works returned');for(const row of r.items){const x=(await database.query('SELECT name,content FROM personal_works WHERE id=$1 AND account_id=$2',[row.id,a.id])).rows[0];assert(x&&row.name===x.name,'List ownership/name matches stored row');}});
   const work=(await database.query('SELECT id,name,content,revision FROM personal_works WHERE account_id=$1 ORDER BY id LIMIT 1',[a.id])).rows[0];
   if(work){sampledWorks++;await call('GET','/api/v1/works/'+encodeURIComponent(work.id),'/api/v1/works/:id','existing-data',token,undefined,200,r=>{assert(r.id===work.id&&r.name===work.name&&r.revision===work.revision,'Stored work scalar fields match');assert(JSON.stringify(r.content)===JSON.stringify(work.content),'Stored work content unchanged');});}
   await call('GET','/api/v1/conversations?limit=10','/api/v1/conversations','existing-data',token,undefined,200,async r=>{assert(Array.isArray(r.items),'Conversation list');for(const row of r.items)assert((await database.query('SELECT 1 FROM conversations WHERE id=$1 AND account_id=$2',[row.id,a.id])).rowCount===1,'Stored conversation ownership');});
   const conversation=(await database.query('SELECT id,title,revision FROM conversations WHERE account_id=$1 ORDER BY id LIMIT 1',[a.id])).rows[0];
   if(conversation){sampledConversations++;await call('GET','/api/v1/conversations/'+encodeURIComponent(conversation.id),'/api/v1/conversations/:id','existing-data',token,undefined,200,r=>assert(r.id===conversation.id&&r.title===conversation.title&&r.revision===conversation.revision,'Stored conversation fields match'));
    await call('GET','/api/v1/conversations/'+encodeURIComponent(conversation.id)+'/messages','/api/v1/conversations/:id/messages','existing-data',token,undefined,200,async r=>{assert(Array.isArray(r.items),'Messages returned');for(const item of r.items){const stored=(await database.query('SELECT content,role FROM messages WHERE id=$1 AND conversation_id=$2',[item.id,conversation.id])).rows[0];assert(stored&&item.content===stored.content&&item.role===stored.role,'Stored message content matches');}});}
   await call('GET','/admin/v1/product/accounts/'+encodeURIComponent(a.id),'/admin/v1/product/accounts/:id','admin','mk-root-fixture',undefined,200,r=>assert(r&&typeof r==='object','Existing account detail returned'));
  }
  for(const path of ['overview','accounts','publications','tickets','dashboard?view=overview'])await call('GET','/admin/v1/product/'+path,'/admin/v1/product/'+path.split('?')[0],'admin','mk-root-fixture',undefined,200,r=>assert(r&&typeof r==='object','Admin query returned object'));
  const token='sk-local-copy-fixture';const me=await call('GET','/api/v1/me','/api/v1/me','test-data',token);
  const body={kind:'character',name:'Isolated local-data HTTP fixture',content:{identity:'Local acceptance character',opening:'Hello'}};const key=randomUUID();
  const work=await call('POST','/api/v1/works','/api/v1/works','test-data',token,body,200,r=>assert(typeof r.id==='string','Created fixture work'),key);
  if(work&&me){
   await call('POST','/api/v1/works','/api/v1/works','test-data',token,body,200,r=>assert(r.id===work.id,'Idempotent replay same work'),key);
   assert((await database.query('SELECT count(*)::int AS n FROM personal_works WHERE account_id=$1',[me.account_id])).rows[0].n===1,'One fixture work after replay');
   const path='/api/v1/works/'+encodeURIComponent(work.id);
   const updated=await call('PATCH',path,'/api/v1/works/:id','test-data',token,{revision:work.revision,name:'Updated local-data HTTP fixture'},200,r=>assert(r.revision===work.revision+1,'Revision increments once'));
   await call('PATCH',path,'/api/v1/works/:id','test-data',token,{revision:work.revision,name:'Stale revision'},409,r=>assert(r.error?.code==='revision_conflict','Stale revision rejected'));
   if(updated){await call('GET',path,'/api/v1/works/:id','test-data',token,undefined,200,r=>assert(r.name===updated.name&&r.revision===updated.revision,'Read updated work'));
    await call('DELETE',path,'/api/v1/works/:id','test-data',token,{revision:updated.revision},200,r=>assert(r.deleted===true,'Fixture work removed'));
    await call('GET',path,'/api/v1/works/:id','test-data',token,undefined,404,r=>assert(r.error?.code==='not_found','Deleted work unavailable'));}
  }
  return {mode:'restored-existing-data',sampledAccounts,sampledWorks,sampledConversations,requests:cases.length,passed:cases.filter(x=>x.passed).length,failed:cases.filter(x=>!x.passed).length,modelCalls,storageCalls,storageSignCalls,blockedExternalRequests,safety:{modelCalls,storageIO:storageCalls,storageSignCalls,blockedExternalRequests,externalNetworkPermitted:false},controlledUpstreamCalls:upstreamCalls,workerStarted:false,orm:{tables:ormChecks.length,nonemptyTables:ormChecks.filter(x=>x.sampledRows>0).length,sampledRows:ormChecks.reduce((n,x)=>n+x.sampledRows,0),failed:ormChecks.filter(x=>!x.passed).length,checks:ormChecks},cases};
 }finally{
  for(const server of servers)await server.shutdown();
  if(upstream)await new Promise<void>(resolve=>{upstream!.close(()=>resolve());upstream!.closeAllConnections();});
  globalThis.fetch=fetchOriginal;await database.end().catch(()=>{});rmSync(directory,{recursive:true,force:true});
 }
}
