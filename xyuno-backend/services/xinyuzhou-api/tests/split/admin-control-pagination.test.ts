import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateComponent} from '../../src/data/migrations/runner.js';
import {PgControlRepository} from '../../src/data/repositories/admin-control.js';

test('task and action identity pages preserve filtered totals, duplicate task actions, null joins, tenant scope and full payloads',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'control_paging');let release=()=>{};t.after(async()=>{release();await db.close();await pg.close();});await db.migrate();await db.transaction(c=>migrateComponent(c,'control',db.schema));
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a'),('b','tenant-b','up-b')");
 const payload={marker:'完整负载',content:'模拟正文'.repeat(10000)};
 for(const [id,account,status,kind,date] of [['t1','a','completed','turn','2026-01-01'],['t2','a','pending','summary','2026-01-02'],['t3','a','failed','turn','2026-01-02'],['t4','b','completed','turn','2026-01-03']])await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,result,created_at) VALUES($1,$2,$1,$3,$1,$4,$5,$4,$6)",[id,account,kind,JSON.stringify(payload),status,date+'T00:00:00Z']);
 for(const [id,tenant,task,status,action,capability] of [['l1','tenant-a','t1','failed','alpha','test.cap'],['l2','tenant-a','t1','completed','beta','test.cap'],['l3','tenant-a','t3','failed','alpha','other'],['l4','tenant-b','t4','completed','alpha','test.cap'],['l5','tenant-a',null,'completed','beta','test.cap']])await db.query("INSERT INTO business_action_ledger(id,action_id,action,capability_id,tenant_id,task_id,status,result,metadata,created_at) VALUES($1,$1,$2,$3,$4,$5,$6,$7,$7,'2026-01-01T00:00:00Z')",[id,action,capability,tenant,task,status,JSON.stringify(payload)]);
 const client=await db.connect();release=()=>client.release();const repo=new PgControlRepository(client);
 const first=await repo.listTasks('tenant-a','',2,0),second=await repo.listTasks('tenant-a','',2,2);
 assert.deepEqual(first.map(r=>r.id),['t3','t2']);assert.deepEqual(second.map(r=>r.action_id),['l2','l1']);assert.ok([...first,...second].every(r=>r.total===4));assert.equal(first[1].action_id,null);assert.deepEqual(first[0].input,payload);assert.deepEqual(first[0].result,payload);
 assert.equal((await repo.listTasks(null,'',10,0))[0].total,5);assert.equal((await repo.listTasks('tenant-other','',10,0)).length,0);assert.equal((await repo.listTasks('tenant-a','failed',10,0))[0].total,2);
 assert.deepEqual((await repo.listTasks('tenant-a','',10,0,undefined,'queued')).map(r=>r.id),['t2']);assert.deepEqual((await repo.listTasks('tenant-a','',10,0,undefined,undefined,'summary')).map(r=>r.id),['t2']);
 assert.deepEqual((await repo.listTasks('tenant-a','',10,0,{field:'task_status',direction:'asc'})).map(r=>r.id),['t1','t1','t3','t2']);assert.equal((await repo.listTasks('tenant-a','',1))[0].total,null);
 const actions=await repo.listActions('tenant-a','',2,0),later=await repo.listActions('tenant-a','',2,2);assert.deepEqual(actions.map(r=>r.id),['l5','l3']);assert.deepEqual(later.map(r=>r.id),['l2','l1']);assert.ok([...actions,...later].every(r=>r.total===4));assert.deepEqual(actions[0].metadata,payload);assert.deepEqual(actions[0].result,payload);
 assert.deepEqual((await repo.listActions('tenant-a','alpha',10,0)).map(r=>r.id),['l3','l1']);assert.equal((await repo.listActions('tenant-a','test.cap',10,0))[0].total,3);assert.deepEqual((await repo.listActions('tenant-a','',10,0,undefined,'failed')).map(r=>r.id),['l3','l1']);
 assert.deepEqual((await repo.listActions('tenant-a','',10,0,{field:'action',direction:'asc'})).map(r=>r.id),['l3','l1','l5','l2']);assert.equal((await repo.listActions('tenant-other','',10,0)).length,0);assert.equal((await repo.listActions('tenant-a','',1))[0].total,null);
});
