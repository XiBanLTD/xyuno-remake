import express from 'express';
import {securityAuditAdmin} from '../../src/api/security-audit/admin.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgRiskReviewStore} from '../../src/data/security-audit/risk-reviews.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';
import type {AuditDashboardRecordFilter} from '../../src/business/ports/security-audit.js';

test('dashboard drill reconciles isolated tenant/date/source/version pages, exports and review readback',async()=>{
 const database=await localCaseDatabase();
 const db=new Database(database.config);
 try {
  await migrateCaseSchema(db);
  const service=new SecurityAudit(new PgAuditStore(db),{configured:()=>false,read:async()=>{throw Error('unexpected upstream');}});
  const root={id:'root',role:'superadmin'},actor={id:'reviewer',role:'reviewer',tenant_id:'tenant-a',permissions:['product.security-risk.review','product.security-audit.export']};
  const insert=async(id:string,raw:Record<string,unknown>={},tenant:string|null='tenant-a',time='2026-11-02T04:00:00Z',risk:string|null='R3',code='query_security_check_pro')=>{
   await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,account_id,tenant_id,risk_level,content) VALUES($1,$1,$2,$3,$4,'account',$5,$6,'PRIVATE_CONTENT')`,[id,code,time,{source:'realtime_guardrail',model_id:'model',model_version:'v1',policy_ref:'policy',policy_version:'p1',secret:'PRIVATE_SECRET',...raw},tenant,risk]);
  };
  await insert('privacy-probe',{excluded_test_data:false},'tenant-a','2026-10-21T04:00:00Z');
  const ordinary={...actor,permissions:[]};
  assert.ok(!JSON.stringify(await service.detail(ordinary,'privacy-probe')).includes('PRIVATE_'));
  await assert.rejects(service.content(ordinary,'privacy-probe'),{code:'permission_denied'});
  await assert.rejects(service.exportRecords(ordinary,{page:1,page_size:25,kind:'all',linked:'',risk_level:'',q:''}),{code:'permission_denied'});
  await assert.rejects(service.content({...ordinary,tenant_id:'tenant-b',permissions:['product.security-audit.content']},'privacy-probe'),
   {code:'record_content_unavailable'});
  assert.equal((await service.content({...ordinary,permissions:['product.security-audit.content']},'privacy-probe')).content,'PRIVATE_CONTENT');
  const access=(await db.query("SELECT actor_id,tenant_id,access_kind,target,row_count FROM business_archive.moderation_audit_access")).rows;
  assert.deepEqual(access,[{actor_id:actor.id,tenant_id:'tenant-a',access_kind:'record_content',target:'privacy-probe',row_count:1}]);
  for(let i=0;i<12;i++)await insert('row-'+String(i).padStart(2,'0'));
  await insert('start',{},'tenant-a','2026-11-01T16:00:00Z');
  await insert('before',{},'tenant-a','2026-11-01T15:59:59Z');
  await insert('after',{},'tenant-a','2026-11-02T16:00:00Z');
  await insert('foreign',{},'tenant-b');await insert('unlinked',{},null);
  await insert('safe',{},'tenant-a',undefined,'R0');
  await insert('unknown',{},'tenant-a',undefined,null,'unknown_service');
  await insert('cloud',{source:'cloud'},'tenant-a',undefined,'high');
  await insert('card',{source:'publication_review'},'tenant-a',undefined,'high','card_publication_review');
  await insert('version',{model_version:'v2',policy_version:'p2'});
  await insert('excluded',{excluded_test_data:true});
  await db.query(`UPDATE business_archive.security_audit_records SET labels=$1 WHERE id='row-00'`,[JSON.stringify(['暴力','暴力风险','色情','未成年人安全','政治敏感','恐怖主义','自伤','广告'])]);
  await db.query(`UPDATE business_archive.security_audit_records SET raw=raw || '{"status":"detected"}'::jsonb WHERE id='row-00'`);
  await db.query(`UPDATE business_archive.security_audit_records SET raw=raw || '{"status":"unconfirmed","failure_reason":"timeout"}'::jsonb WHERE id='row-01'`);
  // A single explicit category also reconciles, while unrelated/no labels stay out.
  await db.query(`UPDATE business_archive.security_audit_records SET labels='violence' WHERE id='row-02'`);
  const matrix=await service.dashboard(actor,'all','all','2026-11-02','2026-11-02');
  assert.equal(matrix.risk_categories?.length,7);
  assert.equal(matrix.technical_confirmed_count,1);
  assert.equal(matrix.technical_failed_count,1);
  assert.equal(matrix.technical_unknown_count,15);
  assert.equal(matrix.unique_user_count,1);
  assert.equal(matrix.risk_categories?.find(c=>c.id==='violence')?.count,2);
  assert.equal(matrix.risk_categories?.find(c=>c.id==='self_harm')?.by_risk.R3,1);
  assert.equal(matrix.categorized_risk_count,2);
  assert.equal(matrix.multi_category_count,1);
  assert.equal(matrix.uncategorized_risk_count,13);
  const filter:AuditDashboardRecordFilter={dimension:'all',scenario:'all',metric:'total',page:1,page_size:10};
  const read=(extra:Partial<AuditDashboardRecordFilter>={},who:{id:string;role:string;tenant_id?:string}=actor)=>service.dashboardRecords(who,{...filter,...extra},'2026-11-02','2026-11-02');
  const first=await read(),second=await read({page:2});
  assert.equal(first.total,17);assert.equal(first.page,1);assert.equal(first.page_size,10);
  const ids=[...first.items,...second.items].map(r=>r.id);
  assert.equal(new Set(ids).size,17);
  for(const id of ['before','after','foreign','unlinked','excluded','card'])assert.ok(!ids.includes(id),id);
  assert.ok(ids.includes('start'));assert.ok(ids.includes('unknown'));
  assert.equal((await read({metric:'risk'})).total,15);
  assert.equal((await read({audit_source:'realtime'})).total,16);
  assert.equal((await read({audit_source:'cloud'})).total,1);
  assert.equal((await read({scenario:'card',audit_source:'card'})).total,1);
  assert.equal((await read({model_id:'model',model_version:'v2',policy_ref:'policy',policy_version:'p2'})).total,1);
  assert.equal((await read({model_id:'absent'})).total,0);
  assert.equal((await read({page:99})).items.length,0);
  assert.equal((await read({tenant_id:'tenant-a'},root)).total,17);
  await assert.rejects(read({tenant_id:'tenant-b'}));
  await assert.rejects(read({}, {...actor,tenant_id:undefined}));
  await assert.rejects(read({}, {...actor,role:'user'}));
  const exported=await service.dashboardRecords(actor,filter,'2026-11-02','2026-11-02',true);
  assert.ok('csv' in exported);
  assert.equal(exported.record_count,first.total);
  for(const id of ids)assert.ok(exported.csv.includes(id));
  for(const secret of ['PRIVATE_','before','after','foreign','excluded'])assert.ok(!exported.csv.includes(secret));
  assert.ok(!JSON.stringify(first).includes('PRIVATE_'));
  const reviews=new PgRiskReviewStore(db);
  const opened=await reviews.open({audit_record_id:'row-00',tenant_id:'tenant-a',account_id:'account',direction:'input'});
  await reviews.decide(opened.id,'tenant-a',0,'confirmed','PRIVATE_REASON','reviewer');
  const reread=await read({page_size:100});
  const reviewed=reread.items.find(r=>r.id==='row-00')!;
  assert.equal(reviewed.review_state,'confirmed');assert.equal(reviewed.risk_review_id,opened.id);
  assert.ok(!JSON.stringify(reread).includes('PRIVATE_'));
  const app=express();
  app.use(async(req,res,next)=>{try{
   const url=new URL(req.originalUrl,'http://localhost');
   const who=req.headers['x-role']==='admin'?{...actor,role:'admin',permissions:[]}:actor;
   res.json(await securityAuditAdmin(service,{actor:who,method:req.method,path:url.pathname,url,body:undefined}));
  }catch(error){next(error);}});
  app.use((error:any,_req:any,res:any,_next:any)=>res.status(error.status??500).json({code:error.code}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  try {
   const address=server.address();assert.ok(address&&typeof address!=='string');
   const base=`http://127.0.0.1:${address.port}/admin/v1/product/security-audit`;
   const query='start_date=2026-11-02&end_date=2026-11-02';
   for(const invalid of ['page=0','page_size=101','metric=no','audit_source=no','dimension=no','scenario=no','model_id=','risk_category=','risk_category=no&metric=risk','risk_category=violence','risk_category=violence&metric=total']){
    assert.equal((await fetch(base+'/dashboard/records?'+query+'&'+invalid)).status,400,invalid);
   }
   assert.equal((await fetch(base+'/dashboard/records?'+query+'&tenant_id=tenant-b')).status,403);
   const selected=await (await fetch(base+'/dashboard/records?'+query+'&model_version=v2&policy_version=p2')).json();
   assert.equal(selected.total,1);assert.equal(selected.items[0].id,'version');
   const summary=await (await fetch(base+'/dashboard?'+query+'&model_version=v2&policy_version=p2')).json();
   assert.equal(summary.total,selected.total);
   const httpExport=await (await fetch(base+'/dashboard/records/export?'+query)).json();
   assert.equal(httpExport.record_count,first.total);
   for(const category of ['sexual','minor','political','violence','terrorism','self_harm','other']){
    const params=query+'&metric=risk&risk_category='+category;
    const response=await fetch(base+'/dashboard/records?'+params+'&page_size=1');
    assert.equal(response.status,200);
    const records=await response.json();
    assert.equal(records.total,matrix.risk_categories?.find(c=>c.id===category)?.count);
    assert.deepEqual(records.items.map((r:any)=>r.id),category==='violence'?['row-02']:['row-00']);
    const next=await (await fetch(base+'/dashboard/records?'+params+'&page_size=1&page=2')).json();
    assert.deepEqual(next.items.map((r:any)=>r.id),category==='violence'?['row-00']:[]);
    const csv=await (await fetch(base+'/dashboard/records/export?'+params)).json();
    assert.equal(csv.record_count,records.total);assert.ok(csv.csv.includes('row-00'));
    assert.ok(!JSON.stringify(csv).includes('PRIVATE_'));
    const empty=await (await fetch(base+'/dashboard/records?'+params+'&model_version=v2')).json();
    assert.equal(empty.total,0);
   }
   const restricted=await (await fetch(base+'/dashboard/records?'+query+'&page_size=100',{headers:{'x-role':'admin'}})).json();
   const row=restricted.items.find((item:any)=>item.id==='row-00');
   assert.equal(row.review_state,null);assert.equal(row.risk_review_id,null);
  } finally {server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}

  // Reimport overlapping hours and a late record through the real sync upsert.
  const store=new PgAuditStore(db);
  const existing=(await db.query<any>(`SELECT * FROM business_archive.security_audit_records WHERE id='row-00'`)).rows[0];
  const late={...existing,id:'late-record',detection_request_id:'late-record',request_time:'2026-11-02T06:00:00Z'};
  for(let attempt=0;attempt<2;attempt++){
   await db.query(`UPDATE business_archive.security_audit_settings SET lease_id='matrix-lease',window_start='2026-11-01T16:00:00Z',window_end='2026-11-02T16:00:00Z',window_target_end='2026-11-02T16:00:00Z' WHERE singleton`);
   await store.finish({id:'matrix-lease'} as any,[existing,late,late],false);
  }
  const afterLate=await service.dashboard(actor,'all','all','2026-11-02','2026-11-02');
  assert.equal(afterLate.total,18);
  assert.equal(afterLate.risk_count,16);
  assert.equal(afterLate.unique_user_count,1);
  const lateExport=await service.dashboardRecords(actor,filter,'2026-11-02','2026-11-02',true);
  assert.ok('csv' in lateExport);
  assert.equal(lateExport.record_count,18);
  assert.equal(lateExport.csv.split('late-record').length-1,1); // one exported record

 } finally {await db.pool.end();await database.close();}
});
