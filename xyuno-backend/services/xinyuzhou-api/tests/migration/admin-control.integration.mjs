import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { ControlService, recordAction, updateAction, updateActionById, taskView } from '../../src/runtime/admin-control.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('layered control keeps scoped capabilities, action ledger and admin replay atomic',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'control_migration');
 t.after(async()=>{await db.close();pg.close();});
 await db.migrate();
 const control=new ControlService(db);
 await control.migrate();await control.migrate();
 const actor={id:'operator',role:'superadmin'},dealer={id:'dealer',role:'dealer',tenant_id:'tenant-a'};
 const account={tenant_id:'tenant-a',applicationId:'app-a'};
 const invoke=(method,path,body,key,admin=actor,query='')=>control.adminHandle({actor:admin,method,path,url:new URL('http://fixture'+path+query),body,requestId:key});
 await t.test('defaults and scoped priority stay unchanged',async()=>{
  assert.equal((await control.require(account,'work.create')).enabled,true);
  assert.equal((await control.effective(account,'future.feature')).state,'deferred');
  await assert.rejects(control.require(account,'future.feature'),{status:403,code:'capability_disabled',details:{}});
  const global=await invoke('POST','/admin/v1/capabilities',{capability_id:'work.create',state:'deferred'},'global-control');
  await assert.rejects(control.require(account,'work.create'),{status:403});
  const scoped=await invoke('POST','/admin/v1/capabilities',{capability_id:'work.create',tenant_id:'tenant-a',app_id:'app-a',state:'sandbox'},'scoped-control');
  assert.equal((await control.require(account,'work.create')).id,scoped.id);
  assert.equal((await control.effective({tenant_id:'other'},'work.create')).id,global.id);
  const own=await invoke('GET','/admin/v1/capabilities',{},undefined,dealer);
  assert.deepEqual(own.items.map(row=>row.id),[scoped.id]);
  await assert.rejects(invoke('GET','/admin/v1/capabilities',{},undefined,dealer,'?tenant_id=other'),{status:403,code:'permission_denied'});
 });
 await t.test('parallel replay is one policy and one audit record; conflicting key fails',async()=>{
  const body={capability_id:'conversation.turn',tenant_id:'tenant-a',state:'enabled'};
  const created=await Promise.all(Array.from({length:12},()=>invoke('POST','/admin/v1/capabilities',body,'parallel-control')));
  assert.equal(new Set(created.map(row=>row.id)).size,1);
  assert.equal((await db.query("SELECT count(*)::int n FROM business_action_ledger WHERE action_id='admin:operator:parallel-control'")).rows[0].n,1);
  await assert.rejects(invoke('POST','/admin/v1/capabilities',{...body,state:'deferred'},'parallel-control'),{status:409,code:'idempotency_conflict'});
  const id=created[0].id;
  await assert.rejects(invoke('PATCH','/admin/v1/capabilities/'+id,{revision:9,state:'deferred'},'bad-revision'),{status:409,code:'revision_conflict'});
  assert.equal((await db.query("SELECT count(*)::int n FROM business_action_ledger WHERE action_id='admin:operator:bad-revision'")).rows[0].n,0);
  const updated=await invoke('PATCH','/admin/v1/capabilities/'+id,{revision:0,state:'deferred'},'update-control');
  assert.equal(updated.revision,1);
  assert.equal((await control.effective(account,'conversation.turn')).state,'deferred');
  await assert.rejects(invoke('POST','/admin/v1/capabilities',body,'duplicate-scope'),{status:409,code:'capability_scope_conflict'});
 });
 await t.test('action updates retain status mapping, metadata merging and caller transaction',async()=>{
  await db.transaction(async c=>{
   await recordAction(c,{action_id:'task-action',task_id:'task-fixture',status:'queued',metadata:{initial:true},result:{n:1}});
   await updateAction(c,'task-fixture','pending',{n:2},{code:'diagnostic'});
  });
  let row=(await db.query("SELECT * FROM business_action_ledger WHERE action_id='task-action'")).rows[0];
  assert.equal(row.status,'queued');assert.deepEqual(row.metadata,{initial:true,error:{code:'diagnostic'}});assert.deepEqual(row.result,{n:2});
  await assert.rejects(db.transaction(async c=>{await updateActionById(c,'task-action','completed');throw new Error('rollback');}),/rollback/);
  row=(await db.query("SELECT * FROM business_action_ledger WHERE action_id='task-action'")).rows[0];
  assert.equal(row.status,'queued');
  await db.transaction(c=>updateActionById(c,'task-action','anything-unknown'));
  assert.equal((await db.query("SELECT status FROM business_action_ledger WHERE action_id='task-action'")).rows[0].status,'unknown');
  const view=taskView({id:'j',status:'pending',kind:'polish',conversation_id:null,request_id:'r',result:{},error:null});
  assert.equal(view.status,'pending');assert.equal(view.task_status,'queued');assert.equal(view.action,'assist.polish');assert.equal(view.next_poll_ms,2000);
 });
 await t.test('task pages stay within the authenticated tenant and respect their selected size', async()=>{
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('own','tenant-a','own'),('outside','other','outside')");
  await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status) SELECT 'job-'||n, CASE WHEN n=4 THEN 'outside' ELSE 'own' END,'request-'||n,'polish','fixture','{}','pending' FROM generate_series(1,4)n");
  const first=await invoke('GET','/admin/v1/tasks',{},undefined,dealer,'?limit=2&offset=0');
  const second=await invoke('GET','/admin/v1/tasks',{},undefined,dealer,'?limit=2&offset=2');
  const asc=await invoke('GET','/admin/v1/tasks',{},undefined,dealer,'?sort=id:asc&limit=2&offset=0');
  assert.deepEqual(asc.items.map(t=>t.id),['job-1','job-2']);
  const desc=await invoke('GET','/admin/v1/tasks',{},undefined,dealer,'?sort=id:desc&limit=2&offset=2');
  assert.deepEqual(desc.items.map(t=>t.id),['job-1']);
  assert.equal(first.total,3);assert.equal(second.total,3);assert.equal(first.items.length,2);assert.equal(second.items.length,1);
  assert.equal(new Set([...first.items,...second.items].map(row=>row.id)).size,3);
  assert.ok([...first.items,...second.items].every(row=>row.account_id==='own'));
  await db.query("UPDATE generation_jobs SET status='running',kind='turn' WHERE id='job-2'");
  await db.query("UPDATE generation_jobs SET kind='other-tenant-kind' WHERE id='job-4'");
  const page = await invoke('GET','/admin/v1/tasks',{},undefined,dealer,'?with_filter_options=1&statuses=queued,failed&kinds=polish,turn&sort=id:asc&limit=1&offset=1');
  assert.equal(page.total,2);
  assert.deepEqual(page.kinds,['polish','turn']);
  assert.deepEqual(page.items.map(row => row.id),['job-3']);
  const none = await invoke('GET','/admin/v1/tasks',{},undefined,dealer,'?statuses=running&kinds=polish&offset=0');
  assert.equal(none.total,0);
  await assert.rejects(invoke('GET','/admin/v1/tasks',{},undefined,dealer,'?statuses=pending,unknown'),{status:400});
 });
 await t.test('API validation order and unsupported routes match legacy',async()=>{
  assert.equal(await invoke('GET','/admin/v1/unknown',{},undefined),undefined);
  // Q13/D3 用户 2026-12-28 授权（T13-4）：方法先于 key 判定，不带 key 的 DELETE 也是 405。
  await assert.rejects(invoke('DELETE','/admin/v1/capabilities',{},undefined),{status:405,code:'method_not_allowed'});
  await assert.rejects(invoke('DELETE','/admin/v1/capabilities',{},'valid-request'),{status:405,code:'method_not_allowed'});
  await assert.rejects(invoke('POST','/admin/v1/tasks',{},'valid-request'),{status:405});
  const actions=await invoke('GET','/admin/v1/actions',{},undefined,actor,'?offset=0');
  assert.ok(actions.items.length>=4);
  const filtered = await invoke('GET','/admin/v1/actions',{},undefined,actor,'?statuses=unknown,failed&limit=1&offset=0');
  assert.equal(filtered.total,1);
  assert.equal(filtered.items[0].action_id,'task-action');
  const byId=await invoke('GET','/admin/v1/actions',{},undefined,actor,'?sort=action_id:asc&limit=2&offset=1');
  assert.deepEqual(byId.items.map(r=>r.action_id),actions.items.map(r=>r.action_id).sort().slice(1,3));
  await assert.rejects(invoke('GET','/admin/v1/actions',{},undefined,actor,'?sort=metadata:asc'),{status:400});
  const second=await invoke('GET','/admin/v1/actions',{},undefined,actor,'?limit=2&offset=2');
  assert.deepEqual(second.items,actions.items.slice(2,4));
  assert.equal(second.total,actions.total);
  await assert.rejects(invoke('GET','/admin/v1/actions',{},undefined,actor,'?offset=-1'),{status:400});
 });
});
