import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgWorkflowStore} from '../../src/data/cases/workflows.js';
import type {AuditPeriod,AuditScope,AuditFilter,AuditUserFilter} from '../../src/business/ports/security-audit.js';

const scope:AuditScope={superadmin:true};
const period:AuditPeriod={days:1,time_zone:'Asia/Shanghai',start_at:'2026-11-30T16:00:00Z',end_at:'2026-12-01T16:00:00Z',grain:'day',counting_unit:'scan_record'};
const recordFilter:AuditFilter={kind:'',q:'',risk_level:'',linked:'',page:1,page_size:10};
const userFilter:AuditUserFilter={page:1,page_size:10,q:'',risk:'all'};
const recordsFilter={dimension:'all' as const,scenario:'all' as const,metric:'total' as const,page:1,page_size:10};
const window={from:'2026-11-19',to:'2026-11-21'};

// Reads statement_timeout inside each transaction the store opens, just before COMMIT.
function spy(db:Database){
 const seen:string[]=[];
 const original=db.transaction.bind(db);
 db.transaction=((fn:Parameters<Database['transaction']>[0],options?:Parameters<Database['transaction']>[1])=>original(async client=>{
  const result=await fn(client);
  seen.push((await client.query('SHOW statement_timeout')).rows[0].statement_timeout);
  return result;
 },options)) as Database['transaction'];
 return seen;
}

const auditCalls=(store:PgAuditStore)=>({
 dashboard:()=>store.dashboard(scope,period),
 dashboardRecords:()=>store.dashboardRecords(scope,period,recordsFilter),
 statistics:()=>store.statistics(),
 list:()=>store.list(scope,recordFilter),
 exportRecords:()=>store.exportRecords(scope,recordFilter,5000),
 users:()=>store.users(scope,period,userFilter),
 user:()=>store.user(scope,period,'account','tenant'),
 exportUsers:()=>store.exportUsers(scope,period,userFilter,5000),
});
const workflowCalls=(store:PgWorkflowStore)=>({
 workload:()=>store.workload(null,window,''),
 workloadDetail:()=>store.workloadDetail(null,window,'','alice'),
});

test('injected read timeout is set inside every admin read transaction and is absent without injection',async t=>{
 const server=await localCaseDatabase(),db=new Database(server.config,'public');
 t.after(async()=>{await db.close();await server.close();});await migrateCaseSchema(db);
 const seen=spy(db);
 const calls={...auditCalls(new PgAuditStore(db,db,7000)),...workflowCalls(new PgWorkflowStore(db,7000))};
 for(const [name,call] of Object.entries(calls)){
  seen.length=0;await call();
  assert.ok(seen.length>=1,name+' uses a transaction');
  assert.ok(seen.every(value=>value==='7s'),`${name}: ${seen.join(',')}`);
 }
 const plain={...auditCalls(new PgAuditStore(db)),...workflowCalls(new PgWorkflowStore(db))};
 for(const [name,call] of Object.entries(plain)){
  seen.length=0;await call();
  assert.ok(seen.length>=1,name+' uses a transaction');
  assert.ok(seen.every(value=>value==='0'),`${name} without injection: ${seen.join(',')}`);
 }
});

test('a blocked admin read stops with query_timeout while the same read without injection is not limited',async t=>{
 const server=await localCaseDatabase(),db=new Database(server.config,'public');
 const locker=new pg.Client(server.config);
 t.after(async()=>{await locker.end().catch(()=>{});await db.close();await server.close();});await migrateCaseSchema(db);
 await locker.connect();
 await locker.query('BEGIN');
 await locker.query('LOCK TABLE business_archive.security_audit_records, business_archive.work_orders IN ACCESS EXCLUSIVE MODE');
 const limited=new PgAuditStore(db,db,300),workflows=new PgWorkflowStore(db,300);
 for(const [name,call] of [['dashboardRecords',()=>limited.dashboardRecords(scope,period,recordsFilter)],['workload',()=>workflows.workload(null,window,'')]] as const){
  const started=Date.now();
  await assert.rejects(call(),{code:'query_timeout',status:503},name);
  assert.ok(Date.now()-started<5000,name+' returned promptly');
 }
 // Without injection the read waits for the lock instead of timing out.
 const unlimited=new PgAuditStore(db).dashboardRecords(scope,period,recordsFilter);
 const early=await Promise.race([unlimited.then(()=>'done',()=>'failed'),new Promise(resolve=>setTimeout(()=>resolve('waiting'),1000))]);
 assert.equal(early,'waiting');
 await locker.query('COMMIT');
 await unlimited;
});
