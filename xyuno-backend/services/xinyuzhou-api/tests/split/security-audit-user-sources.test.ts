import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {SecurityAudit,normalizeAuditRecord} from '../../src/business/security-audit/service.js';

test('user analysis includes stable publication identities without manufacturing cloud risk and excludes proven test records',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
 t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);
 const store=new PgAuditStore(db),root={id:'root',role:'superadmin'},tenant={id:'staff',role:'dealer',tenant_id:'tenant-a'};
 const make=(id:string,account:string,service:string,extra:Record<string,unknown>={})=>Object.assign(normalizeAuditRecord({RequestId:id,ServiceCode:service,RequestTime:'2026-11-06T02:00:00Z',RiskLevel:'high',Labels:'political',...extra}),{account_id:account,tenant_id:'tenant-a'});
 const records=[make('cloud','mixed','query_security_check_pro'),make('review','mixed','card_publication_review',{status:'rejected'}),make('review-only','publisher','card_publication_review',{status:'approved'}),make('excluded','seed','card_publication_review',{excluded_test_data:true,status:'rejected'}),Object.assign(make('other-tenant','private','card_publication_review',{status:'approved'}),{tenant_id:'tenant-b'})];
 await store.change({revision:0,enabled:false,start_at:'2026-11-01T00:00:00Z',interval_minutes:5},'root');const lease=await store.claim(true);assert.ok(lease);await store.finish(lease,records,true);
 const service=new SecurityAudit(store,{configured:()=>false,read:async()=>{throw Error('No cloud calls');}}),filter={page:1,page_size:25,q:'',risk:'all' as const};
 const users=await service.users(tenant,filter,'2026-11-01','2026-11-10');assert.equal(users.total,2);assert.equal(users.summary.record_count,3);assert.equal(users.summary.cloud_record_count,1);assert.equal(users.summary.publication_review_count,2);assert.equal(users.summary.publication_rejected_count,1);assert.equal(users.summary.linked_risk_count,1);assert.equal(users.summary.risk_rate,1);assert.equal(users.overall_trend.reduce((sum,point)=>sum+(point.total??0),0),3);assert.equal(users.overall_trend.reduce((sum,point)=>sum+(point.risk_count??0),0),1);assert.ok(users.overall_trend.every(point=>point.risk_count!==null),'imported overall risk counts include true archive zeros');assert.deepEqual(users.publication_status,[{status:'approved',count:1},{status:'rejected',count:1}]);assert.equal(users.cloud_stages.find(stage=>stage.id==='input')?.total,1);
 const mixed=users.items.find(r=>r.account_id==='mixed')!;assert.equal(mixed.record_count,2);assert.equal(mixed.risk_count,1);assert.equal(mixed.risk_rate,1);assert.equal(mixed.unknown_count,0);
 const publisher=users.items.find(r=>r.account_id==='publisher')!;assert.equal(publisher.risk_count,0);assert.equal(publisher.risk_rate,null);assert.deepEqual(publisher.top_labels,[]);
 const publisherDetail=await service.user(tenant,'publisher','tenant-a','2026-11-01','2026-11-10');assert.ok(publisherDetail.trend.filter(point=>point.total!==null&&point.total>0).every(point=>point.risk_count===null),'publication-only days have no cloud risk sample');
 assert.ok(users.trend.every(point=>point.total!==null&&point.active_users!==null),'archive query returns real zero counts for no-record days');assert.ok(users.trend.filter(point=>point.total===0).every(point=>point.risk_count===null),'days without cloud samples retain null risk');assert.equal(users.stages.find(stage=>stage.id==='card')?.total,2);assert.equal(users.stages.find(stage=>stage.id==='unknown')?.total,0);
 const detail=await service.user(tenant,'publisher',undefined,'2026-11-01','2026-11-10');assert.deepEqual(detail.by_risk,[]);assert.equal(detail.recent_records[0].service_code,'card_publication_review');
 const risky=await service.users(tenant,{...filter,risk:'risk'},'2026-11-01','2026-11-10');assert.deepEqual(risky.items.map(r=>r.account_id),['mixed']);
 const exported=await store.exportUsers({superadmin:false,tenant_id:'tenant-a'},{days:10,time_zone:'Asia/Shanghai',start_at:'2026-10-31T16:00:00Z',end_at:'2026-11-10T16:00:00Z',grain:'day',counting_unit:'scan_record'},filter,5000);assert.equal(exported.total,2);assert.equal(exported.items.find(r=>r.account_id==='publisher')?.risk_rate,null);
 const all=await service.users(root,filter,'2026-11-01','2026-11-10');assert.equal(all.total,3);await assert.rejects(service.user(tenant,'private','tenant-b','2026-11-01','2026-11-10'),{code:'user_audit_not_found'});
});
