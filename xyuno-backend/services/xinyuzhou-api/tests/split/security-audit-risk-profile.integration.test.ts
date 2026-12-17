import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgRiskReviewStore} from '../../src/data/security-audit/risk-reviews.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';

test('user risk profile isolates tenant and detection dates, counts human decisions and protects review evidence',async()=>{
 const admin=new pg.Client({host:'127.0.0.1',port:5432,database:'postgres'});
 await admin.connect();
 const name='risk_profile_'+randomUUID().replaceAll('-','');
 await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');
 const db=new Database({host:'127.0.0.1',port:5432,database:name});
 try {
  await migrateCaseSchema(db);
  const reviews=new PgRiskReviewStore(db);
  const insert=async(id:string,options:{tenant?:string;time?:string;attribution?:string;direction?:string;linkDirection?:string;service?:string;state?:'confirmed'|'dismissed';pending?:boolean;raw?:Record<string,unknown>;risk?:string}={})=>{
   const tenant=options.tenant??'tenant-a',direction=options.direction??'input';
   await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,account_id,tenant_id,risk_level,content,link_evidence) VALUES($1,$1,$2,$3,$4,'same-account',$5,$7,'PRIVATE_ORIGINAL_CONTENT',$6)`,[id,options.service??(direction==='output'?'response_security_check_pro':'query_security_check_pro'),options.time??'2026-11-02T04:00:00Z',{source:options.service==='card_publication_review'?'user_report':'realtime_guardrail',content_source:options.attribution??'current_user',input_attribution:options.attribution??'current_user',direction,content:'PRIVATE_RAW_CONTENT',...options.raw},tenant,{direction:options.linkDirection??direction},options.risk??'R3']);
   if(options.state||options.pending){const row=await reviews.open({audit_record_id:id,tenant_id:tenant,account_id:'same-account',direction:direction==='output'?'output':'input'});if(options.state)await reviews.decide(row.id,tenant,0,options.state,'PRIVATE_REVIEW_REASON','reviewer');}
  };
  await insert('confirmed-first',{state:'confirmed',time:'2026-11-01T16:00:00Z'});
  await insert('confirmed-second',{state:'confirmed',raw:{request_id:'same-user-operation'}});
  await insert('confirmed-replay',{state:'confirmed',raw:{request_id:'same-user-operation'}});
  await insert('dismissed',{state:'dismissed'});
  await insert('pending',{pending:true});
  await insert('only-ai');
  await insert('model',{direction:'output',attribution:'model_output',state:'confirmed'});
  await insert('mixed',{attribution:'mixed_context',state:'confirmed'});
  await insert('conflict',{linkDirection:'output',state:'confirmed'});
  await insert('report',{service:'card_publication_review'});
  await insert('other-tenant',{tenant:'tenant-b',state:'confirmed'});
  await insert('before',{time:'2026-11-01T15:59:59Z',state:'confirmed'});
  await insert('after',{time:'2026-11-02T16:00:00Z',state:'confirmed'});
  await insert('related-conflict',{state:'confirmed',raw:{related_account_id:'other-account'}});
  await insert('R0',{state:'confirmed',risk:'R0'});
  await insert('excluded',{state:'confirmed',raw:{excluded_test_data:true}});
  const service=new SecurityAudit(new PgAuditStore(db),{configured:()=>false,read:async()=>{throw new Error('unexpected remote read');}});
  const root={id:'root',role:'superadmin'};
  const detail=await service.user(root,'same-account','tenant-a','2026-11-02','2026-11-02');
  const profile=detail.risk_profile;
  assert.ok(profile);
  assert.equal(profile.confirmed_user_violations,2);
  assert.equal(profile.repeat_confirmations,1);
  assert.equal(profile.pending,1);
  assert.equal(profile.dismissed,1);
  assert.equal(profile.model_output_confirmed,1);
  assert.equal(profile.ai_hits,6);
  assert.equal(profile.recent_reviews.filter(r=>r.counts_as_user_violation).length,2);
  assert.ok(profile.latest_user_violation?.counts_as_user_violation);
  assert.ok(profile.recent_reviews.every(r=>!['before','after','other-tenant'].includes(r.audit_record_id)));
  for(const row of profile.recent_reviews)assert.deepEqual(Object.keys(row).sort(),['id','audit_record_id','direction','state','input_attribution','counts_as_user_violation','request_time','decided_at'].sort());
  assert.ok(!JSON.stringify(profile).includes('PRIVATE_'));
  const reviewer={id:'reviewer',role:'reviewer',tenant_id:'tenant-a',permissions:['product.security-risk.review']};
  assert.deepEqual((await service.user(reviewer,'same-account',undefined,'2026-11-02','2026-11-02')).risk_profile,profile);
  assert.deepEqual((await service.user({...reviewer,role:'dealer'},'same-account',undefined,'2026-11-02','2026-11-02')).risk_profile,profile);
  for(const actor of [{...reviewer,permissions:[]},{...reviewer,role:'admin'},{...reviewer,role:'dealer',permissions:[]}])assert.equal((await service.user(actor,'same-account',undefined,'2026-11-02','2026-11-02')).risk_profile,undefined);
  await assert.rejects(service.user({...reviewer,tenant_id:null},'same-account','tenant-a','2026-11-02','2026-11-02'));
  await assert.rejects(service.user(reviewer,'same-account','tenant-b','2026-11-02','2026-11-02'));
  const filter={page:1,page_size:25,q:'',risk:'realtime' as const};
  const listed=await service.users(reviewer,filter,'2026-11-02','2026-11-02');
  assert.equal(listed.total,1);
  assert.equal(listed.items[0].realtime_hit_count,6);
  const exported=await service.exportUsers({...reviewer,permissions:[...reviewer.permissions,'product.security-audit.export']},filter,'2026-11-02','2026-11-02');
  assert.ok(JSON.stringify(exported).includes('same-account'));
  for(const actor of [{...reviewer,permissions:[]},{...reviewer,role:'admin'},{...reviewer,role:'dealer',permissions:[]}]){
   await assert.rejects(service.users(actor,filter,'2026-11-02','2026-11-02'));
   await assert.rejects(service.exportUsers(actor,filter,'2026-11-02','2026-11-02'));
  }
  for(let i=0;i<12;i++)await insert('recent-model-'+i,{direction:'output',attribution:'model_output',state:'confirmed',time:'2026-11-02T05:00:00Z'});
  const older=(await service.user(root,'same-account','tenant-a','2026-11-02','2026-11-02')).risk_profile!;
  assert.equal(older.recent_reviews.length,10);
  assert.ok(older.recent_reviews.every(row=>!row.counts_as_user_violation));
  assert.equal(older.latest_user_violation?.audit_record_id,'confirmed-replay');
  assert.equal(older.confirmed_user_violations,2);
 } finally {await db.pool.end();await admin.query('DROP DATABASE '+name);await admin.end();}
});
