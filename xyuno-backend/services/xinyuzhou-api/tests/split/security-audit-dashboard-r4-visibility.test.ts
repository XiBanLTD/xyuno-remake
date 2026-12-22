import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';
import type {AuditDashboardRecordFilter} from '../../src/business/ports/security-audit.js';

test('dashboard summary hides R4 exactly like the detail list unless the actor may review safety risk',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
 t.after(async()=>{await db.close();await pg.close();});await migrateCaseSchema(db);
 const rows:[string,string,string][]=[['a-r0','R0','tenant-a'],['a-r3','R3','tenant-a'],['a-r4-1','R4','tenant-a'],['a-r4-2','R4','tenant-a'],['b-r4','R4','tenant-b']];
 for(const [id,risk,tenant] of rows){
  await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,tenant_id,risk_level,raw) VALUES($1,$1,'query_security_check_pro','2026-12-01T10:00:00+08:00',$2,$3,'{"source":"realtime_guardrail","direction":"input"}')`,[id,tenant,risk]);
 }
 const service=new SecurityAudit(new PgAuditStore(db),{configured:()=>false,read:async()=>{throw Error('must not contact cloud');}});
 const filter:AuditDashboardRecordFilter={dimension:'all',scenario:'all',metric:'total',page:1,page_size:10};
 const read=async(actor:{id:string;role:string;tenant_id?:string;permissions?:string[]})=>{
  const summary=await service.dashboard(actor,'all','all','2026-12-01','2026-12-01');
  const detail=await service.dashboardRecords(actor,filter,'2026-12-01','2026-12-01');
  return {summary,detail};
 };
 const plain={id:'dealer',role:'dealer',tenant_id:'tenant-a',permissions:[]};
 const reviewer={id:'reviewer',role:'dealer',tenant_id:'tenant-a',permissions:['product.security-risk.review']};
 const root={id:'root',role:'superadmin'};

 const hidden=await read(plain);
 assert.equal(hidden.summary.total,2);assert.equal(hidden.summary.risk_count,1);
 assert.equal(hidden.summary.total,hidden.detail.total);
 assert.ok(!hidden.detail.items.some(item=>item.risk_level==='R4'));
 assert.ok(!hidden.summary.by_risk.some(item=>item.name==='R4'));

 const visible=await read(reviewer);
 assert.equal(visible.summary.total,4);assert.equal(visible.summary.total,visible.detail.total);
 assert.ok(visible.summary.by_risk.some(item=>item.name==='R4'&&item.count===2));

 const all=await read(root);
 assert.equal(all.summary.total,5);assert.equal(all.summary.total,all.detail.total);

 // Concurrent callers with different permissions never see each other's result.
 const [a,b]=await Promise.all([read(plain),read(reviewer)]);
 assert.deepEqual([a.summary.total,b.summary.total],[2,4]);
});
