// Runs the real Business ingress and UserSync against a new isolated local PG database.
// No existing Business/Client service is restarted or reconfigured.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,rm,mkdir,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.ts';
import {migrateCaseSchema} from '../../xyuno-backend/services/xinyuzhou-api/src/data/cases/migrations.ts';
import {PgUserSummaryStore} from '../../xyuno-backend/services/xinyuzhou-api/src/data/ingest/user-summaries.ts';
import {UserSummaries} from '../../xyuno-backend/services/xinyuzhou-api/src/business/ingest/user-summaries.ts';
import {UserSync} from '../../xyuno-backend/services/xinyuzhou-api/src/business/ingest/user-sync.ts';
import {caseListener} from '../../xyuno-backend/services/xinyuzhou-api/src/api/cases/archive-listener.ts';
import {registerUserSummaryIngest} from '../../xyuno-backend/services/xinyuzhou-api/src/api/ingest/user-summaries.ts';
import {clientUserData} from '../../xyuno-backend/services/xinyuzhou-api/src/api/ingest/user-data-reader.ts';
import {IngestSettingsService} from '../../xyuno-backend/services/xinyuzhou-api/src/business/ingest/ingest-settings.ts';
import {PgIngestSettingsStore} from '../../xyuno-backend/services/xinyuzhou-api/src/data/ingest/ingest-settings.ts';
import {IngestMetrics} from '../../xyuno-backend/services/xinyuzhou-api/src/business/ingest/ingest-metrics.ts';
import {PgIngestMetricsStore} from '../../xyuno-backend/services/xinyuzhou-api/src/data/ingest/ingest-metrics.ts';
import {registerIngestSettings} from '../../xyuno-backend/services/xinyuzhou-api/src/api/ingest/ingest-settings.ts';
import {registerIngestMetrics,dataAccessStatusAdmin} from '../../xyuno-backend/services/xinyuzhou-api/src/api/ingest/ingest-metrics.ts';
const directory=fileURLToPath(new URL('.',import.meta.url));
const temp=await mkdtemp(join(tmpdir(),'xyuno-gin-verify-'));
const token=randomBytes(32).toString('hex');
let child:ReturnType<typeof spawn>|undefined;
let pgStarted=false;
const pgBin=process.env.XINYUZHOU_TEST_PG_BIN||'/opt/homebrew/opt/postgresql@18/bin';
let db:Database|undefined;
let manager:Database|undefined;
let isolatedName:string|undefined;
let listener:ReturnType<typeof caseListener>|undefined;
try {
 if(process.env.GIN_TEST_PG_SOCKET){
  assert.ok(process.env.GIN_TEST_PG_DATA,'GIN_TEST_PG_DATA must identify the confirmed local PG directory');
  const config={host:process.env.GIN_TEST_PG_SOCKET,user:process.env.GIN_TEST_PG_USER||'postgres',port:Number(process.env.GIN_TEST_PG_PORT||5432)};
  manager=new Database({...config,database:'postgres'},'public');
  const {rows:[server]}=await manager.pool.query("SELECT current_setting('data_directory') directory, inet_server_addr() address");assert.equal(server.address,null);assert.equal(await realpath(server.directory),await realpath(process.env.GIN_TEST_PG_DATA));
  isolatedName='xyuno_gin_'+randomUUID().replaceAll('-','');await manager.pool.query('CREATE DATABASE '+isolatedName+' TEMPLATE template0');db=new Database({...config,database:isolatedName},'public');
 }else{
  execFileSync(join(pgBin,'initdb'),['-D',join(temp,'pgdata'),'-A','trust','-U','postgres','--no-locale','-E','UTF8'],{stdio:'pipe'});
  execFileSync(join(pgBin,'pg_ctl'),['-D',join(temp,'pgdata'),'-l',join(temp,'postgres.log'),'-o',`-F -k ${temp} -h '' -p 5432`,'-w','start'],{stdio:'pipe'});pgStarted=true;
  db=new Database({host:temp,database:'postgres',user:'postgres',port:5432},'public');
 }
 await migrateCaseSchema(db);
 const store=new PgUserSummaryStore(db),summaries=new UserSummaries(store);
 const settings=new IngestSettingsService(new PgIngestSettingsStore(db));
 const metrics=new IngestMetrics(new PgIngestMetricsStore(db));
 listener=caseListener(token,async()=>{},app=>{
  registerUserSummaryIngest(app,summaries,async()=>{});registerIngestSettings(app,settings,async()=>{});registerIngestMetrics(app,metrics,async()=>{});
  // Test-only authenticated HTTP wrapper invokes the exact production admin status handler.
  app.get('/admin/v1/product/data-access/status',async(_req,res)=>res.json({code:'ok',data:await dataAccessStatusAdmin(metrics,{method:'GET',actor:{id:'verify',role:'superadmin'}} as Parameters<typeof dataAccessStatusAdmin>[1])}));
 });
 await new Promise<void>(done=>listener!.listen(0,'127.0.0.1',done));
 const businessPort=(listener.address() as {port:number}).port;
 const reservation=createServer();await new Promise<void>(done=>reservation.listen(0,'127.0.0.1',done));const ginPort=(reservation.address() as {port:number}).port;await new Promise<void>((done,fail)=>reservation.close(e=>e?fail(e):done()));
 const tokenFile=join(temp,'test.token');await writeFile(tokenFile,token,{mode:0o600});
 const configFile=join(temp,'config.json');await writeFile(configFile,JSON.stringify({listen:`127.0.0.1:${ginPort}`,token_file:tokenFile,transport:{mode:'plain'},business:{origin:`http://127.0.0.1:${businessPort}`,token_file:tokenFile,transport:{mode:'plain'}}}));
 const build=spawn('go',['build','-o',join(temp,'gin-test-server'),'.'],{cwd:directory,env:{...process.env,GOCACHE:process.env.GOCACHE||'/tmp/xyuno-gin-go-cache'},stdio:'inherit'});
 assert.equal(await new Promise(done=>build.once('exit',done)),0,'Go build failed');
 const origin=`http://127.0.0.1:${ginPort}`;
 const launch=async()=>{
  child=spawn(join(temp,'gin-test-server'),['-config',configFile],{cwd:directory,stdio:['ignore','ignore','pipe']});let childError='';child.stderr!.on('data',b=>{childError+=b});
  let ready=false;for(let i=0;i<100;i++){if(child.exitCode!==null)throw Error(childError);try{ready=(await fetch(origin+'/healthz')).ok}catch{}if(ready)break;await new Promise(done=>setTimeout(done,50))};assert.ok(ready,'Gin did not start');
 };
 await launch();
 const push=async(dry_run?:boolean)=>{const res=await fetch(origin+'/test/push',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({count:3,...(dry_run===undefined?{}:{dry_run})})});const result=await res.json() as {code:string;dry_run:boolean;account_ids:string[];receipt:{data:{results:{result:string}[]}}};assert.equal(res.status,200,JSON.stringify(result));assert.equal(result.code,'ok');assert.ok(result.receipt.data.results.every(r=>r.result==='accepted'));return result};
 const dry=await push();assert.equal(dry.dry_run,true);assert.equal((await summaries.list({role:'superadmin'},{})).total,0);
 const real=await push(false);assert.equal(real.dry_run,false);assert.equal(real.account_ids.length,3);assert.equal(new Set(real.account_ids).size,3);
 const peer={origin,token};const sync=new UserSync(store,clientUserData(peer));let refreshed=0;
 for(const id of real.account_ids){assert.match(id,/^demo-gin-[a-f0-9]{32}$/);assert.equal(await sync.refresh(id),true);refreshed++;const detail=await summaries.detail({role:'superadmin'},id);assert.equal(detail.detail?.id,id);assert.equal(detail.display_name?.startsWith('[Gin 假数据]'),true);assert.equal(detail.tenant_id,'demo-gin');assert.equal(detail.sync_state,'synced');}
 // Enable the optional sender only after checking the unchanged manual dry-run contract.
 child!.kill('SIGTERM');await new Promise(done=>child!.once('exit',done));
 await writeFile(configFile,JSON.stringify({listen:`127.0.0.1:${ginPort}`,token_file:tokenFile,transport:{mode:'plain'},business:{origin:`http://127.0.0.1:${businessPort}`,token_file:tokenFile,transport:{mode:'plain'}},auto_sync:{state_file:join(temp,'auto-sync.json'),count:1}}));
 await launch();
 const statusUrl=`http://127.0.0.1:${businessPort}/admin/v1/product/data-access/status`;
 const readStatus=async()=>{const res=await fetch(statusUrl,{headers:{Authorization:'Bearer '+token}});assert.equal(res.status,200);return await res.json() as {data:{streams:{stream:string;state:string;acked_through_seq:string;pending:number;blocked:number}[]}}};
 let status=await readStatus();
 for(let i=0;i<100 && status.data.streams.length<2;i++){await new Promise(done=>setTimeout(done,50));status=await readStatus()}
 assert.equal(status.data.streams.length,2);
 assert.deepEqual(status.data.streams.map(s=>s.stream),['account.stats','account.summary']);
 assert.ok(status.data.streams.every(s=>s.state==='healthy' && s.acked_through_seq==='1' && s.pending===0 && s.blocked===0));
 const autoRows=(await summaries.list({role:'superadmin'},{})).items.filter(row=>!real.account_ids.includes(row.account_id));
 assert.equal(autoRows.length,1);const autoId=autoRows[0]!.account_id;
 assert.equal(await sync.refresh(autoId),true);
 assert.equal((await summaries.detail({role:'superadmin'},autoId)).detail?.id,autoId);
 // A real process restart restores reverse-readable state and does not create another user.
 child!.kill('SIGTERM');await new Promise(done=>child!.once('exit',done));await launch();
 await summaries.requestSync(autoId,true);assert.equal(await sync.refresh(autoId),true);
 assert.equal((await summaries.list({role:'superadmin'},{})).total,4);
 status=await readStatus();assert.ok(status.data.streams.every(s=>s.acked_through_seq==='1'));
 const result={passed:true,transport:'plain',business_ingress:'real caseListener + registerUserSummaryIngest',database:'new isolated database, removed on exit',dry_run_accepted:dry.receipt.data.results.length,stored_accounts:real.account_ids.length,readback_accounts:refreshed,account_ids:real.account_ids,auto_sync:{account_id:autoId,restart_readback:true,status:status.data.streams}};
 const output=resolve(directory,'../../.runtime/gin-test-server');await mkdir(output,{recursive:true});await writeFile(join(output,'business-verification.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
} finally {
 if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(done=>child!.once('exit',done))}
 if(listener)await new Promise<void>((done,fail)=>listener!.close(e=>e?fail(e):done()));
 await db?.close();if(manager){if(isolatedName)await manager.pool.query('DROP DATABASE '+isolatedName+' WITH (FORCE)');await manager.close()};if(pgStarted)execFileSync(join(pgBin,'pg_ctl'),['-D',join(temp,'pgdata'),'-m','fast','-w','stop'],{stdio:'pipe'});await rm(temp,{recursive:true,force:true});
}
