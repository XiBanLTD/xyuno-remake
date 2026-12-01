import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {SecurityAudit,normalizeAuditRecord} from '../../src/business/security-audit/service.js';
import {AliyunScanReader} from '../../src/infrastructure/security-audit/aliyun.js';
import type {ScanReader} from '../../src/business/ports/security-audit.js';
const root={id:'root',role:'superadmin'},tenant={id:'operator',role:'dealer',tenant_id:'tenant-a'};
const raw={RequestId:'detection-one',BailianRequestId:'bailian-one',ServiceCode:'query_security_check_pro',RequestTime:'2026-11-30 10:00:00',RiskLevel:'high',Labels:'political',Suggestion:'review',ScanResult:'{"Suggestion":"review"}'};
test('security audit: idempotent page writes, verified association, tenant isolation, raw preservation, resume, failures and settings CAS',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);
 const store=new PgAuditStore(db);let failing=false,calls=0;
 const reader:ScanReader={configured:()=>true,read:async()=>{calls++;if(failing)throw Error('fixture failure');return {items:[raw,{...raw,RequestId:'unmatched',BailianRequestId:'other',RiskLevel:'none'}],total:2,query_request_id:'query-id-not-detection'};}};
 const service=new SecurityAudit(store,reader,async()=>[{bailian_request_id:'bailian-one',account_id:'account-a',tenant_id:'tenant-a',card_id:'card-a',conversation_id:'conversation-a',evidence:{source:'fixture-verified-id'}}]);
 await assert.rejects(service.settings(tenant),{code:'permission_denied'});
 let settings=await service.settings(root);assert.equal(settings.enabled,false);
 await service.change(root,{revision:0,enabled:true,start_at:'2026-11-29T00:00:00Z',interval_minutes:5});
 await assert.rejects(service.change(root,{revision:0,enabled:true,start_at:'2026-11-29T00:00:00Z',interval_minutes:5}),{code:'revision_conflict'});
 assert.equal((await service.sync(root)).processed,2);assert.equal(calls,1);
 const filter={kind:'all',q:'',risk_level:'',linked:'',page:1,page_size:25};
 const all=await service.list(root,filter);assert.equal(all.total,2);const linked=all.items.find(x=>x.account_id)!;assert.equal(linked.content,null);assert.deepEqual(linked.raw,raw);assert.equal(linked.scan_result,raw.ScanResult);assert.equal(linked.detection_request_id,'detection-one');
 assert.equal((await service.list(tenant,filter)).total,1);assert.equal((await service.list({...tenant,tenant_id:'other'},filter)).total,0);
 assert.equal((await service.list(root,{...filter,q:'bailian-one'})).total,1);assert.equal((await service.list(root,{...filter,kind:'card'})).total,1);
 await assert.rejects(service.detail(tenant,all.items.find(x=>!x.account_id)!.id),{code:'record_not_found'});
 await service.sync(root);assert.equal((await service.list(root,filter)).total,2,'overlap does not duplicate records');
 const dash=await service.dashboard(root);assert.equal(dash.total,2);assert.equal(dash.risk_count,1);assert.equal(dash.linked_count,1);assert.equal(dash.unlinked_count,1);
 assert.equal((await service.users(tenant)).items[0].account_id,'account-a');
 settings=await service.settings(root);const watermark=settings.watermark;failing=true;await assert.rejects(service.sync(root));settings=await service.settings(root);assert.equal(settings.status,'failed');assert.equal(settings.watermark,watermark);assert.equal(settings.last_error,'scan_sync_failed');
 const claimed=await store.claim(true);assert.ok(claimed);assert.equal(await store.claim(true),null);await store.fail(claimed,'fixture_failure');
 await db.query("UPDATE business_archive.security_audit_settings SET start_at='2026-11-29 00:00:00.123456+00',watermark='2026-11-29 02:00:00+00'");
 const precise=await service.settings(root);await service.change(root,{revision:precise.revision,enabled:true,start_at:precise.start_at,interval_minutes:10});
 assert.equal(Date.parse((await store.read()).watermark!),Date.parse('2026-11-29T02:00:00Z'),'unchanged PostgreSQL timestamp precision must not reset the watermark');

});
test('security audit: page cursor resumes and oversized windows split without advancing watermarks',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);const store=new PgAuditStore(db);let total=101;const pages:number[]=[];
 const service=new SecurityAudit(store,{configured:()=>true,read:async input=>{pages.push(input.page);return {items:total===101&&input.page===1?Array.from({length:100},(_,i)=>({...raw,RequestId:String(i)})):[raw],total,query_request_id:null};}});
 await service.change(root,{revision:0,enabled:true,start_at:'2026-11-29T00:00:00Z',interval_minutes:1});
 await service.sync(root);assert.equal((await store.read()).next_page,2);assert.equal((await store.read()).watermark,null);await service.sync(root);assert.deepEqual(pages,[1,2]);assert.ok((await store.read()).watermark);
 total=50000;const before=await store.read();assert.equal((await service.sync(root)).status,'window_split');const after=await store.read();assert.equal(after.watermark,before.watermark);assert.equal(after.next_page,1);assert.ok(after.window_end);
 assert.throws(()=>normalizeAuditRecord({...raw,RequestId:undefined}),{code:'invalid_provider_record'});
});
test('Aliyun reader uses signed read-only RPC, correct identifiers and no credential exposure on errors',async()=>{
 let requestBody='';const reader=new AliyunScanReader({ALIBABA_CLOUD_ACCESS_KEY_ID:'test-id',ALIBABA_CLOUD_ACCESS_KEY_SECRET:'test-secret'},async(url,init)=>{assert.equal(url,'https://green-cip.cn-shanghai.aliyuncs.com/?RegionId=cn-shanghai');assert.equal(init?.method,'POST');requestBody=String(init?.body);return Response.json({Success:true,Code:200,RequestId:'query-id',Data:{TotalCount:1,Items:[raw]}});});
 const page=await reader.read({start:'2026-11-29T16:00:00Z',end:'2026-11-30T16:00:00Z',page:1,page_size:100});const body=new URLSearchParams(requestBody);assert.equal(body.get('Action'),'GetScanResult');assert.equal(body.get('Version'),'2022-09-26');assert.equal(body.get('ResourceType'),'multiModal');assert.equal(body.get('StartDate'),'2026-11-30 00:00:00');assert.equal(body.get('Sort'),'{"RequestTime":"asc"}');assert.ok(body.get('Signature'));assert.equal(page.query_request_id,'query-id');assert.equal(page.items[0].RequestId,'detection-one');
 const absent=new AliyunScanReader({});assert.equal(absent.configured(),false);await assert.rejects(absent.read({start:'',end:'',page:1,page_size:1}),{code:'credentials_required'});
});

test('security audit rejects incomplete final pages and traverses split overlap windows without watermark regression',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);const store=new PgAuditStore(db);
 let mode='missing';const service=new SecurityAudit(store,{configured:()=>true,read:async()=>({items:mode==='missing'?[]:[raw],total:1,query_request_id:null})});
 await service.change(root,{revision:0,enabled:true,start_at:'2026-11-29T00:00:00Z',interval_minutes:1});
 await assert.rejects(service.sync(root),{code:'incomplete_provider_page'});assert.equal((await store.read()).watermark,null);
 mode='complete';await service.sync(root);const before=(await store.read()).watermark!;
 const lease=await store.claim(true);assert.ok(lease);const target=(await store.read()).window_target_end!;
 const smallEnd=new Date(Date.parse(lease.start)+1000).toISOString();await store.shrink(lease,smallEnd);
 const small=await store.claim(true);assert.ok(small);await store.finish(small,[],true);
 const state=await store.read();assert.equal(Date.parse(state.watermark!),Date.parse(before));assert.equal(Date.parse(state.window_start!),Date.parse(smallEnd));assert.equal(Date.parse(state.window_end!),Date.parse(target));
 const rest=await store.claim(true);assert.ok(rest);await store.finish(rest,[],true);assert.equal(Date.parse((await store.read()).watermark!),Date.parse(target));assert.equal((await store.read()).window_target_end,null);
});
