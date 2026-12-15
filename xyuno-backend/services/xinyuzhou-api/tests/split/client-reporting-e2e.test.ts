import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { localCaseDatabase } from '../helpers/case-split-postgres.js';
import { Database } from '../../src/data/database.js';
import { createBusinessApi } from '../../src/runtime/application.js';
import { createEmail } from '../../src/runtime/email.js';
import { serviceCredential } from '../../src/infrastructure/inference/credentials.js';
import { migrateCaseSchema } from '../../src/data/cases/migrations.js';
import { UserSummaries } from '../../src/business/ingest/user-summaries.js';
import { PgUserSummaryStore } from '../../src/data/ingest/user-summaries.js';
import { IngestSettingsService } from '../../src/business/ingest/ingest-settings.js';
import { PgIngestSettingsStore } from '../../src/data/ingest/ingest-settings.js';
import { IngestMetrics } from '../../src/business/ingest/ingest-metrics.js';
import { PgIngestMetricsStore } from '../../src/data/ingest/ingest-metrics.js';
import { caseListener } from '../../src/api/cases/archive-listener.js';
import { registerUserSummaryIngest } from '../../src/api/ingest/user-summaries.js';
import { registerIngestSettings } from '../../src/api/ingest/ingest-settings.js';
import { registerIngestMetrics, dataAccessStatusAdmin } from '../../src/api/ingest/ingest-metrics.js';
const emailConfig = { appId: 'pa_report_test', legalVersion: 'test', loginOnly: true, publicOrigin: 'http://127.0.0.1' };
async function until(check: () => Promise<boolean>, label: string) {
 for(let i=0;i<100;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,100))}throw Error('Timed out waiting for '+label);
}
async function stop(child:ChildProcess){if(child.exitCode!==null)return;child.kill('SIGTERM');await new Promise<void>(resolve=>child.once('exit',()=>resolve()))}

test('normal ingest-only worker syncs actual customer creation, statistics and changes into real Business status',{timeout:45000},async t=>{
 const clientPg=await localCaseDatabase(),businessPg=await localCaseDatabase();
 const clientDb=new Database(clientPg.config),businessDb=new Database(businessPg.config,'public');
 const directory=await mkdtemp(join(tmpdir(),'xyuno-client-reporting-'));
 const credentialFile=join(directory,'service.token'),peerFile=join(directory,'peer.token');
 const credential=serviceCredential(credentialFile),peerToken=randomBytes(32).toString('hex');await writeFile(peerFile,peerToken,{mode:0o600});
 let worker:ChildProcess|undefined;
 t.after(async()=>{if(worker)await stop(worker);await clientDb.close();await businessDb.close();await clientPg.close();await businessPg.close();await rm(directory,{recursive:true,force:true})});
 const migration=createBusinessApi({role:'migration',postgres:clientPg.config,credentialFile,upstream:'http://127.0.0.1:9',legacyAbsent:true,assetStorage:null,emailAuth:emailConfig});
 await migration.ready;await migration.close();await migrateCaseSchema(businessDb);
 const summaries=new UserSummaries(new PgUserSummaryStore(businessDb)),settings=new IngestSettingsService(new PgIngestSettingsStore(businessDb)),metrics=new IngestMetrics(new PgIngestMetricsStore(businessDb));
 const listener=caseListener(peerToken,async()=>{},app=>{
  registerUserSummaryIngest(app,summaries,async()=>{});registerIngestSettings(app,settings,async()=>{});registerIngestMetrics(app,metrics,async()=>{});
  app.get('/admin/v1/product/data-access/status',async(_req,res)=>res.json({code:'ok',data:await dataAccessStatusAdmin(metrics,{method:'GET',actor:{id:'test',role:'superadmin'}} as Parameters<typeof dataAccessStatusAdmin>[1])}));
 });
 await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>listener.close(()=>resolve())));
 const origin='http://127.0.0.1:'+(listener.address() as {port:number}).port;
 const auth=createEmail(clientDb,credential,emailConfig);
 const created=await auth.createCustomer({actor:{id:'admin-test',role:'superadmin',tenant_id:null},body:{name:'自动同步真实入口',email:'reporter@example.invalid',password:'isolated-password',is_beta:false},requestId:randomUUID()}) as {id:string};assert.ok(created.id);
 await clientDb.query("INSERT INTO account_activity(account_id,total_ms,last_active_at) VALUES($1,123456,'2026-11-30T01:02:03Z')",[created.id]);
 const workerDatabaseUrl=new URL('postgresql://localhost/'+clientPg.config.database);
 workerDatabaseUrl.searchParams.set('host',clientPg.config.host);
 workerDatabaseUrl.port=String(clientPg.config.port);
 workerDatabaseUrl.username='user' in clientPg.config ? clientPg.config.user : userInfo().username;
 const launch=()=>{
  const child=spawn(process.execPath,[...(process.versions.bun ? ['run'] : ['--import','tsx']),'src/runtime/worker-main.ts'],{cwd:new URL('../..',import.meta.url),env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,CLIENT_DATABASE_URL:workerDatabaseUrl.toString(),WEBAPP2_SERVICE_TOKEN_FILE:credentialFile,CASE_ARCHIVE_TOKEN_FILE:peerFile,CASE_ARCHIVE_BUSINESS_ORIGIN:origin,CLIENT_WORKER_MODE:'ingest-only',XINYUZHOU_LEGACY_MODE:'none'},stdio:['ignore','pipe','pipe']});
  let output='';child.stderr!.on('data',chunk=>{output+=chunk.toString()});child.once('exit',code=>{if(code)console.error('Test worker exited',output)});return child;
 };
 worker=launch();
 await until(async()=>(await summaries.list({role:'superadmin'},{})).total===1,'automatic customer copy');
 await until(async()=>{const rows=(await metrics.status({id:'test',role:'superadmin'})).streams;return rows.length===2&&rows.every(s=>s.pending===0&&s.acked_through_seq!=='0')},'both checkpoint acknowledgements');
 const detail=await summaries.detail({role:'superadmin'},created.id);assert.equal(detail.display_name,'自动同步真实入口');assert.equal(detail.email,'reporter@example.invalid');assert.equal(detail.online_ms,'123456');
 const response=await fetch(origin+'/admin/v1/product/data-access/status',{headers:{Authorization:'Bearer '+peerToken}});assert.equal(response.status,200);
 const status=await response.json() as {data:{streams:{stream:string;state:string;pending:number;blocked:number}[]}};assert.deepEqual(status.data.streams.map(s=>s.stream),['account.stats','account.summary']);assert.ok(status.data.streams.every(s=>s.state==='healthy'&&s.pending===0&&s.blocked===0));
 await clientDb.query("UPDATE accounts SET display='{\"name\":\"已变更\"}',product_status='suspended' WHERE id=$1",[created.id]);
 await until(async()=>(await summaries.detail({role:'superadmin'},created.id)).display_name==='已变更','committed profile change');
 const before=(await clientDb.query("SELECT count(*)::int n FROM client_reporting_outbox WHERE stream='account.stats'")).rows[0].n;
 await stop(worker);worker=launch();await new Promise(resolve=>setTimeout(resolve,700));
 assert.equal((await clientDb.query("SELECT count(*)::int n FROM client_reporting_outbox WHERE stream='account.stats'")).rows[0].n,before,'restart must preserve the statistics cycle');assert.equal((await summaries.list({role:'superadmin'},{})).total,1);
 console.log(JSON.stringify({client_reporting_e2e:'passed',streams:status.data.streams,registration_entry:'EmailController.createCustomer',worker:'worker-main.ts ingest-only',restart:'preserved account, versions and statistics cycle'}));
});
