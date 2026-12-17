import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';

test('two frozen versions remain distinct while late historical work detections reconcile', async t=>{
 const calls=[];
 const detector={async check(input){
  calls.push(input);
  return {suggestion:'pass',risk_level:'R0',labels:[],request_id:'fixture-'+input.dataId,
   provider:'aliyun_green',region:'cn-shanghai',provider_account_id:'work-fixture-account'};
 }};
 const f=await endpointFixture(t,'frozen-work-reconciliation',{caseArchive:true,separateAdminDatabase:true,
  createTestDatabase:localCaseDatabase,frozenModeration:{policy:async(tenant)=>tenant==='tenant-a'?
   {version:'fixture:9',mode:'enforce',timeout_ms:8000,requests_per_minute:100}:undefined,detector}});
 const db=f.adminServer.business.db;
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
 const flow=await admin('POST','workflows',{tenant_id:'tenant-a',domain:'review',source:'publication',
  config:{name:'发布',reviewers:['operator-root'],actions:['publish'],reasons:[],checks:[]}});
 await admin('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
 const waitForRound=async review=>{
  for(let i=0;i<40;i++){
   const result=(await db.query('SELECT state FROM business_archive.frozen_moderation_jobs WHERE case_id=$1',[review])).rows[0];
   if(result?.state==='completed') return;
   await delay(125);
  }
  assert.fail('frozen review did not finish');
 };
 let work=await f.call('POST','/api/v1/works',{kind:'character',name:'冻结一版',content:{identity:'审阅角色'}});
 const first=await f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'public'});
 await waitForRound(first.review_id);
 work=await f.call('PATCH','/api/v1/works/'+work.id,{revision:work.revision,name:'冻结二版'});
 const path='/api/v1/publications/'+first.id;
 const current=await f.call('GET',path);
 const second=await f.call('PATCH',path,{revision:current.revision,visibility:'public',refresh_content:true});
 await waitForRound(second.review_id);
 assert.notEqual(first.review_id,second.review_id);
 assert.equal(first.id,second.id);
 assert.ok(calls.some(call=>call.content.text==='冻结一版'));
 assert.ok(calls.some(call=>call.content.text==='冻结二版'));
 const readRows=async()=> (await db.query(`SELECT id,detection_request_id,service_code,
   link_evidence->>'attempt_id' attempt_id,raw->>'content_sha256' digest,request_time::text
   FROM business_archive.security_audit_records WHERE raw->>'source'='frozen_work_moderation' ORDER BY id`)).rows;
 const before=await readRows();
 assert.equal(before.length,calls.length);
 assert.deepEqual(new Set(before.map(row=>row.attempt_id)),new Set([first.review_id,second.review_id]));
 assert.equal(new Set(before.map(row=>row.digest)).size,2);
 const sameTimeIso=new Date().toISOString();
 const history=new SecurityAudit(new PgAuditStore(db),{
  configured:()=>true,
  read:async()=>({query_request_id:'fixture-history',total:before.length,
   provider_identity:{provider:'aliyun_green',region:'cn-shanghai'},
   items:before.map(row=>({RequestId:row.detection_request_id,RequestTime:sameTimeIso,AccountId:'work-fixture-account',ServiceCode:row.service_code,RiskLevel:'low'})),
  }),
 });
 await db.query("UPDATE business_archive.security_audit_settings SET start_at=now()-interval '30 minutes'");
 await history.sync({id:'operator-root',role:'superadmin'});
 assert.deepEqual(await readRows(),before);
 assert.equal((await db.query("SELECT count(*)::int n FROM business_archive.security_audit_records WHERE reconciled_to IS NOT NULL AND raw->>'source'='provider_history'")).rows[0].n,before.length);
 const dashboard=await admin('GET','security-audit/dashboard?scenario=card&tenant_id=tenant-a');
 assert.equal(dashboard.work_detection_count,before.length);
 assert.equal(dashboard.work_risk_count,0);
 const list=await admin('GET','security-audit/records?kind=card');
 assert.deepEqual(new Set(list.items.map(item=>item.id)),new Set(before.map(item=>item.id)));
 const csv=await admin('GET','security-audit/dashboard/records/export?scenario=card&tenant_id=tenant-a');
 assert.equal(csv.record_count,before.length);
 for(const row of before) assert.equal(csv.csv.split(row.id).length,2);
 const other=await admin('GET','security-audit/dashboard/records?scenario=card&tenant_id=tenant-b');
 assert.equal(other.total,0);
 const review=await admin('GET','reviews/'+second.review_id);
 assert.equal(review.snapshot.name,'冻结二版');
});
