import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';

test('settings counts provenance independently, groups stored record time in Beijing and never contacts cloud',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
 t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);
 const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 for(const [id,kind,excluded] of [['history','historical_snapshot',false],['simulation','synthetic',false],['ordinary',null,false],['excluded','synthetic',true]] as const){
  await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw) VALUES($1,$1,'query_security_check_pro',$2,$3::jsonb)`,[id,day+'T00:30:00+08:00',JSON.stringify({...(kind?{provenance:{kind}}:{}),excluded_test_data:excluded})]);
 }
 const service=new SecurityAudit(new PgAuditStore(db),{configured:()=>false,read:async()=>{throw Error('must not contact cloud');}});
 const result=await service.settings({id:'root',role:'superadmin'});
 assert.equal(result.credential_configured,false);
 assert.deepEqual([result.dataset.total,result.dataset.historical_count,result.dataset.synthetic_count,result.dataset.other_count],[3,1,1,1]);
 assert.deepEqual(result.dataset.daily,[{date:day,historical_count:1,synthetic_count:1,other_count:1}]);
 assert.equal(result.sync_trend.reduce((sum,row)=>sum+row.synced_count,0),3);
 assert.equal(result.state.last_success_at,null,'record storage does not invent a successful cloud sync');
 await assert.rejects(service.settings({id:'dealer',role:'dealer',tenant_id:'t'}),{code:'permission_denied'});
});

test('dashboard statistics respect Beijing date boundaries and tenant scope',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
 t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);
 for(const [id,date,tenant] of [['in','2026-12-01T00:00:00+08:00','tenant-a'],['out','2026-12-02T00:00:00+08:00','tenant-a'],['foreign','2026-12-01T12:00:00+08:00','tenant-b'],['before','2026-11-30T23:59:59+08:00','tenant-a']] as const){
  await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,tenant_id,raw) VALUES($1,$1,'query_security_check_pro',$2,$3,'{"provenance":{"kind":"synthetic"}}')`,[id,date,tenant]);
 }
 const service=new SecurityAudit(new PgAuditStore(db),{configured:()=>false,read:async()=>{throw Error('must not contact cloud');}});
 const root=await service.dashboard({id:'root',role:'superadmin'},'all','all','2026-12-01','2026-12-01');
 assert.equal(root.dataset.total,2);assert.equal(root.dataset.synthetic_count,2);
 assert.deepEqual(root.dataset.daily,[{date:'2026-12-01',historical_count:0,synthetic_count:2,other_count:0}]);
 const scoped=await service.dashboard({id:'dealer',role:'dealer',tenant_id:'tenant-a'},'all','all','2026-12-01','2026-12-01');
 assert.equal(scoped.dataset.total,1);assert.equal(scoped.dataset.observed_start,scoped.dataset.observed_end);
 assert.equal(scoped.state,undefined);
});
