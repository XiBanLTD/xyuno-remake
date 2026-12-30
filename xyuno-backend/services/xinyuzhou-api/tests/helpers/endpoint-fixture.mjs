import assert from 'node:assert/strict';
import http from 'node:http';
import pgDriver from 'pg';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createXinyuzhouServer} from '../../src/runtime/server.js';
import {temporaryPostgres} from './postgres.mjs';
import {cloneFullDataSeed,fullDataNetworkGuard,inspectAndQuarantineClone} from './full-data-seed.mjs';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`)));
async function close(server){if(!server)return;server.business?.closeSockets?.();clearInterval(server.business?.product?.dashboardSampler);await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await server.businessClosed;}
function sanitize(value,key=''){
 if(key==='sk'||(key==='code'&&/^\d{4}$/.test(String(value)))||/password|issued_sk|credential|secret|authorization|cookie|accesskey|csrf/i.test(key))return '[test-secret-redacted]';
 if(typeof value==='string')return value.length>1200?value.slice(0,1200)+'…':value;
 if(Array.isArray(value))return value.map(v=>sanitize(v));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,sanitize(v,k)]));
 return value;
}
export async function endpointFixture(t,name,options={}){
 if(process.env.XYUNO_TEST_CASE_ARCHIVE==='1'){
  const {localCaseDatabase}=await import('./case-split-postgres.js');
  options={...options,caseArchive:true,separateAdminDatabase:true,createTestDatabase:localCaseDatabase};
 }
 const localSeed=process.env.XYUNO_TEST_CASE_ARCHIVE==='1' && process.env.XYUNO_CASE_TEMPLATE;
 const dataSeed=localSeed || process.env.XYUNO_ENDPOINT_DATA_SEED,schemaArchive=process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE;
 assert(!(dataSeed&&schemaArchive),'Use either full data or schema-only archive mode');
 const createTestDatabase=options.createTestDatabase ?? temporaryPostgres;
 const pg=localSeed?await createTestDatabase(localSeed):dataSeed?await cloneFullDataSeed(dataSeed):await createTestDatabase(),directory=mkdtempSync(join(tmpdir(),'xyuno-endpoint-'));
 if(localSeed)pg.metadata=await inspectAndQuarantineClone(pg.config);
 const networkGuard=dataSeed?fullDataNetworkGuard():null;
 let databaseFixture=dataSeed?pg.metadata:{mode:'fresh-schema'};
 const report=[],upstreamCalls=[],identities=new Map(),revoked=new Set(),objects=new Map();let server,upstreamServer,adminServer,reviewClient,adminPg;
 const forwarded=new Set();
 const listenInternal=async (instance,listenServer=listen)=>{
  instance.internal.on('request',req=>{
   const parent=req.headers['x-parent-request-id'];
   if(typeof parent==='string' && req.headers.authorization==='Bearer '+reviewToken)forwarded.add(parent);
  });
  return listenServer(instance.internal);
 };
 // Valid loopback placeholder until the Client internal listener starts below; never an external target.
 const reviewToken=randomUUID(),reviewPeer={origin:"http://127.0.0.1:1",token:reviewToken}; const splitServers=[]; const splitBases={}; let requestIndex=0;
 const archiveToken=randomUUID(); let archivePeer,archiveOrigin;
 const actors=['alice','bob','carol','reader','teen'];
 for(const actor of actors)identities.set('sk-endpoint-'+actor,{tenant_id:actor==='carol'?'tenant-b':'tenant-a',user_id:actor,application_id:'app-fixture',token_id:'key-'+actor,scopes:actor==='reader'?['history:read']:['history:read','history:write','chat:text','chat:voice']});
 const tokens=Object.fromEntries([...actors.map(a=>[a,'sk-endpoint-'+a]),['root','mk-root-fixture'],['dealer','mk-dealer']]);
 const record=item=>{const safe=dataSeed?{method:item.method,route:item.route,actor:item.actor&&Object.hasOwn(tokens,item.actor)?item.actor:'[identity-redacted]',expectedStatus:item.expectedStatus,actualStatus:item.actualStatus,expectedCode:item.expectedCode,actualCode:item.actualCode,assertions:item.assertions,passed:item.passed,durationMs:item.durationMs,...(item.passed?{}:{failure:'HTTP or business assertion failed'})}:item;report.push({...safe,sequence:report.length+1});};
 const reportDirectory=process.env.XYUNO_ENDPOINT_REPORT_DIR||join(tmpdir(),'xyuno-endpoint-reports');
 t.after(async()=>{
  let finalAdminTables,inspectionError;
  if(adminPg){
   // Use a new test-only connection because some fault scenarios intentionally stop Admin first.
   const inspector=new pgDriver.Client(adminPg.config);
   try{
    await inspector.connect();
    finalAdminTables=(await inspector.query("SELECT count(*)::int n FROM pg_catalog.pg_tables WHERE schemaname NOT LIKE 'pg_%' AND schemaname<>'information_schema'")).rows[0].n;
    databaseFixture.finalAdminUserTables=finalAdminTables;
   }catch(error){inspectionError=error;}finally{await inspector.end();}
  }
  if(networkGuard)databaseFixture.blockedExternalRequests=networkGuard.blocked;
  mkdirSync(reportDirectory,{recursive:true});writeFileSync(join(reportDirectory,name+'.json'),JSON.stringify({name,databaseFixture,cases:report},null,2)+'\n');
  try{await close(server);for(const extra of splitServers)await close(extra);await close(upstreamServer);for(const instance of [reviewClient,server,adminServer])if(instance?.internal?.listening)await close(instance.internal);}finally{try{await adminPg?.close();await pg.close();}finally{networkGuard?.release();rmSync(directory,{recursive:true,force:true});}}
  if(inspectionError)throw inspectionError;
  if(adminPg && !options.caseArchive)assert.equal(finalAdminTables,0,'No endpoint may create or replicate business tables in Admin');
  if(networkGuard)assert.equal(networkGuard.blocked,0,'No non-loopback HTTP may be attempted');
 });
 if(schemaArchive){
  databaseFixture={mode:'restored-schema-only',schema:'webapp2',archiveSha256:createHash('sha256').update(readFileSync(schemaArchive)).digest('hex'),existingBusinessRows:false};
  pg.restoreEndpointSchema(schemaArchive);
 }
 upstreamServer=http.createServer(async(req,res)=>{
  try{
   upstreamCalls.push({method:req.method,path:req.url});
   if(await options.upstreamHandler?.(req,res))return;
   const token=(req.headers.authorization||'').slice(7);
   const reply=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
   if(req.url==='/api/bootstrap' && token==='mk-dashboard-fixture')
    return reply({principal:{id:'ops-dashboard',tenant_id:'tenant-a',role:'admin',capabilities:['product.push_weight.write']}});
   if(req.url==='/api/bootstrap')return token==='mk-root-fixture'?reply({principal:{id:'operator-root',role:'superadmin'}}):token==='mk-dealer'?reply({principal:{id:'tenant-a',role:'admin'}}):reply({},401);
   if(!identities.has(token)||revoked.has(token))return reply({},401);
   if(req.url==='/gateway/v1/identity')return reply(identities.get(token));
   if(req.url==='/gateway/v1/configurations')return reply({default:'test',data:[{id:'test',available:true,application_characters:0}]});
   if(req.url==='/gateway/v1/capabilities')return reply({text:true,audio_input:true,audio_output:true});
   if(req.url==='/gateway/v1/webapp/consent')return reply({accepted:true,version:'test'});
   if(req.url==='/internal/v1/execution-policy')return reply({configuration_id:'test',application_id:'app-fixture',policy_hash:'test',messages:[]});
   reply({error:{code:'fixture_route_missing',message:'Unmodeled test upstream route'}},404);
  }catch(error){if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:'fixture_error',message:error.message}}));}
 });
 const upstream=await listen(upstreamServer),credentialFile=join(directory,'service.token');writeFileSync(credentialFile,'e'.repeat(64),{mode:0o600});
 const storage={put:async(key,data)=>{objects.set(key,Buffer.from(data));},sign:key=>'https://assets.invalid/'+key,read:async key=>{assert.ok(objects.has(key),'mock OSS object exists');return Buffer.from(objects.get(key));},delete:async key=>{objects.delete(key);}};
 const config={postgres:pg.config,upstream,management:upstream,credentialFile,legacyMode:'none',browserSession:{publicOrigin:'http://127.0.0.1'},...options.config};
 if(schemaArchive||dataSeed)config.postgres=pg.config; // The archive mode cannot be redirected to an existing database.
 const serverOptions={config,inferenceModerationPeer:options.inferenceModerationPeer,...(options.modelSync ? {modelSync: options.modelSync} : {}),generationSubmissionTokens:options.generationSubmissionTokens,...(options.visual?{visual:options.visual}:{}),schema:schemaArchive||dataSeed?'webapp2':'endpoint_'+name.replace(/[^a-z0-9_]/g,'_').slice(0,30),assetStorage:options.assetStorage===undefined?storage:options.assetStorage,inference:options.useRuntimeInference ? undefined : options.inference||{budget:async()=>({budget:12000,promptBudget:9100,inputBudget:2900,applicationCharacters:0}),generate:async()=>({text:'测试回复',finish_reason:'stop',request_id:randomUUID()}),cancel:async()=>{}}};
 if(process.env.XYUNO_SPLIT_ENDPOINTS==='1'){
  const migration=createXinyuzhouServer({...serverOptions,role:'migration'});
  try{
   await migration.business.ready;
   if(options.caseArchive){
    const {stageCaseArchives}=await import('../../src/data/case-delivery/backfill.js');
    await stageCaseArchives(migration.business.db);
   }
  }finally{await migration.closeRuntime();}
  if(dataSeed || options.separateAdminDatabase){
   // Start a second empty test database. No Client schema, migrations,
   // data, extensions, foreign servers, or source connection string are installed.
   adminPg=await createTestDatabase();
   assert.notDeepEqual(adminPg.config,pg.config);
   databaseFixture.adminDatabase=adminPg.config.host===pg.config.host?'independent-empty-database':'independent-empty-cluster';
  }
  if(options.caseArchive){
   assert.ok(adminPg,'Case archives require a separate Business database');
   const {migrateBusinessCases}=await import('../../src/runtime/business-case-migration.js');
   await migrateBusinessCases(adminPg.config);
  }
  const startup=options.caseArchive?['business-admin','worker','client','service-admin']:['worker','client','business-admin','service-admin'];
  for(const role of startup){
   const instance=createXinyuzhouServer({...serverOptions,role,
    config:role==='business-admin' && adminPg?{...config,postgres:adminPg.config}:config,
    caseArchiveToken:options.caseArchive && role==='business-admin'?archiveToken:undefined,
    caseArchivePeer:role==='client' || (role==='worker' && options.clientReporting)?archivePeer:undefined,
    inferenceModerationPeer:role==='client'?options.inferenceModerationPeer:undefined,
    reviewPeer:role==='business-admin'?reviewPeer:undefined,reviewToken:role==='client'?reviewToken:undefined,
    frozenModeration:role==='business-admin'?options.frozenModeration:undefined});splitServers.push(instance);await instance.business.ready;
   if(role==='client'){
    reviewClient=instance;
    reviewPeer.origin=await listenInternal(instance,options.reviewListener);
   }
   if(role==='business-admin'){
    adminServer=instance;
    if(options.caseArchive){
     archiveOrigin=await listen(instance.internal);
     archivePeer={origin:archiveOrigin,token:archiveToken,timeoutMs:options.archiveTimeoutMs ?? 2000};
    }
    if(adminPg && !options.caseArchive){
     const userTableCount=await instance.business.db.query("SELECT count(*)::int n FROM pg_catalog.pg_tables WHERE schemaname NOT LIKE 'pg_%' AND schemaname<>'information_schema'");
     assert.equal(userTableCount.rows[0].n,0,'Admin runtime uses its own empty database');
    }
   }
   splitBases[role]=await listen(instance);
  }
 }
 server=createXinyuzhouServer({...serverOptions,caseArchivePeer:archivePeer,role:process.env.XYUNO_SPLIT_ENDPOINTS==='1'?'client':'legacy',reviewToken:options.secondAdminPeer?reviewToken:undefined});
 const secondClientOrigin=options.secondAdminPeer?await listenInternal(server):undefined;
 await server.business.ready;const base=await listen(server);config.browserSession.publicOrigin=base;if(config.emailAuth)config.emailAuth.publicOrigin=base;
 const deniedTemplates=new Set();
 async function call(method,path,body,expect={}){
  const {actor='alice',status=200,code,route=path.split('?')[0],key=randomUUID(),verify,headers={},raw=false}=expect;
  const started=performance.now();let response,result;
  const item={method,route,path,actor,request:sanitize(body),expectedStatus:status,expectedCode:code,assertions:['status',...(code?['error.code']:[]),...(verify?['response/data assertions']:[])]};
  try{
   const destination=process.env.XYUNO_SPLIT_ENDPOINTS!=='1'?base:path.startsWith('/admin/v1/providers')||path.startsWith('/admin/v1/models')||path.startsWith('/admin/v1/procurement')||path.startsWith('/admin/v1/supplier-costs')?splitBases['service-admin']:path.startsWith('/admin/v1/')?splitBases['business-admin']:(requestIndex++%2?splitBases.client:base);
   response=await fetch(destination+path,{method,headers:{...(actor?{Authorization:'Bearer '+(tokens[actor]||actor)}:{}),Origin:base,'Idempotency-Key':key,...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
   const text=await response.text();try{result=JSON.parse(text);}catch{result=raw?text:{raw:text.slice(0,200)};}
   if(splitBases['business-admin'] && destination===splitBases['business-admin']){
    assert.deepEqual(Object.keys(result).sort(),['code','data','message']);
    assert.equal(typeof result.message,'string');assert.ok(result.message.length);
    assert.equal(typeof result.code,'string');
    item.assertions.push('business admin JSON envelope');
    if(forwarded.delete(response.headers.get('x-request-id')))item.assertions.push('authenticated internal HTTP hop');
    if(dataSeed && response.ok && !(options.caseArchive && /^\/admin\/v1\/product\/(reviews|creators|reports|participations|withdrawals)(?:[/?]|$)/.test(path)))assert.ok(item.assertions.includes('authenticated internal HTTP hop'),'Successful admin requests must use Client internal HTTP');
    if(response.ok){assert.equal(result.code,'ok');result=result.data;}
    else{
     assert.equal(result.data,null);assert.ok(result.code && result.code!=='ok');
     const revision=response.headers.get('X-Current-Revision');
     result={error:{code:result.code,message:result.message,...(revision!==null?{revision:Number(revision)}:{})}};
    }
    const template=method+' '+route;
    if(process.env.XYUNO_VERIFY_ADMIN_DENIALS==='1' && !deniedTemplates.has(template)){
     deniedTemplates.add(template);
     await call(method,path,body,{actor:null,status:401,route});
    }
   }
   item.actualStatus=response.status;item.actualCode=result?.error?.code;item.response=sanitize(result);item.durationMs=Math.round(performance.now()-started);
   assert.equal(response.status,status,dataSeed?`${method} ${route}: unexpected status`:`${method} ${path}: ${text.slice(0,1000)}`);if(code)assert.equal(result?.error?.code,code);if(verify)await verify(result,response);
   record({...item,passed:true});return result;
  }catch(error){record({...item,passed:false,failure:error.message});if(dataSeed)throw Error(`${method} ${route}: HTTP or business assertion failed (${item.actualStatus??'no-response'}, ${item.actualCode||'no-code'})`);throw error;}
 }
 const accounts={};
 async function account(actor){if(!accounts[actor])accounts[actor]=await call('GET','/api/v1/me',undefined,{actor,verify:r=>assert.ok(r.account_id)});return accounts[actor];}
 return{clientBases:[splitBases.client,base],archiveOrigin,archivePeer,adminServer,reviewClient,reviewPeer,secondClientOrigin,adminBase:splitBases['business-admin'],databaseFixture,call,account,accounts,db:server.business.db,server,base,upstream,upstreamCalls,identities,revoked,tokens,token:actor=>tokens[actor],objects,storage,config,directory,report,record};
}
