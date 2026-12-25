import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { LegacyProductCore } from '../../src/runtime/product-core.js';
import { mutation } from '../../src/runtime/transactions.js';
import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('product core preserves committed PIN failures, access rules and ordered durable events',async t=>{
 const pg=process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres(),db=new Database(pg.config,'product_core');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 const core=new LegacyProductCore(db,'fixture_product_events');await core.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant','a'),('b','tenant','b')");
 const account={id:'a',tenant_id:'tenant'},other={id:'b',tenant_id:'tenant'};
 const safety=(key,body)=>mutation(db,account,key,body,c=>core.safety(c,{account,method:'PATCH',body}));
 await t.test('PIN failures commit once per request and lock after original five attempts',async()=>{
  assert.deepEqual(await safety('set-pin-initial',{pin:'123456',age:20,youth_enabled:false}),{age:20,youth_enabled:false,pin_set:true,age_verified:false});
  const body={age:21,current_pin:'000000'};
  const first=await safety('pin-failure-1',body);assert.deepEqual(first,{_error:{status:403,code:'invalid_pin',message:'PIN不正确。'}});
  assert.deepEqual(await safety('pin-failure-1',body),first);
  assert.equal((await db.query("SELECT attempts FROM product_safety WHERE account_id='a'")).rows[0].attempts,1);
  for(let i=2;i<=5;i++)assert.equal((await safety('pin-failure-'+i,body))._error.code,'invalid_pin');
  const locked=await safety('pin-after-lock',{age:21,current_pin:'123456'});assert.equal(locked._error.status,429);assert.equal(locked._error.code,'pin_locked');
  assert.equal((await db.query("SELECT attempts FROM product_safety WHERE account_id='a'")).rows[0].attempts,5);
  await db.query("UPDATE product_safety SET locked_until=now()-interval '1 second' WHERE account_id='a'");
  const updated=await safety('pin-unlocked',{age:21,current_pin:'123456'});assert.equal(updated.age,21);
  assert.equal((await db.query("SELECT attempts FROM product_safety WHERE account_id='a'")).rows[0].attempts,0);
  await assert.rejects(safety('pin-invalid-type',{pin:123456,current_pin:'123456'}),TypeError);
 });
 await t.test('youth, support exception, blocks and publication visibility are unchanged',async()=>{
  await safety('enable-youth',{age:15,current_pin:'123456'});
  assert.equal((await core.enforce(account)).youth_enabled,true);
  await assert.rejects(core.enforce(account,{kind:'social'}),{status:403,code:'youth_restricted'});
  await assert.rejects(core.enforce(account,{work:{content:{tags:['18+']}}}),{code:'youth_restricted'});
  await db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility,age_rating) VALUES('pub','b','character','角色','{}','public','general')");
  assert.equal((await db.transaction(c=>core.publication(c,account,'pub'))).id,'pub');
  await db.query("INSERT INTO product_relations(id,account_id,target_id,kind) VALUES('block','b','a','block')");
  await assert.rejects(db.transaction(c=>core.publication(c,account,'pub')),{status:404,code:'not_found'});
  await db.query("UPDATE accounts SET product_status='suspended' WHERE id='a'");
  await assert.rejects(core.enforce(account),{code:'account_unavailable'});
  assert.equal((await core.enforce(account,{kind:'support'})).active,false);
  await db.query("UPDATE accounts SET product_status='active' WHERE id='a'");
 });
 await t.test('events allocate under the global transaction lock, roll back and keep Date/seq values',async()=>{
  let entered;const allocated=new Promise(resolve=>{entered=resolve});let release;const gate=new Promise(resolve=>{release=resolve});
  const first=db.transaction(async c=>{await core.event(c,'a','one','r1',{v:1});entered();await gate;throw new Error('rollback-first');});
  const firstResult=assert.rejects(first,/rollback-first/);await allocated;
  assert.deepEqual(await core.readEvents(account,0),[]);
  const second=db.transaction(c=>core.event(c,'b','two','r2',{v:2}));
  release();await firstResult;const seq=await second;assert.equal(typeof seq,'string');
  const events=await core.readEvents(other,0);assert.equal(events.length,1);assert.equal(events[0].seq,seq);assert.deepEqual(events[0].payload,{v:2});assert.ok(events[0].created_at instanceof Date);
  assert.deepEqual(await core.readEvents(account,0),[]);
 });
 await t.test('presence snapshots keep tenant and global rows in one transaction',async()=>{
  await db.transaction(c=>core.heartbeatPresence(c,account,true));
  await core.sampleDashboardPresence();
  const rows=(await db.query('SELECT tenant_id,logged_in_count,active_sessions FROM dashboard_online_snapshots ORDER BY tenant_id NULLS LAST')).rows;
  assert.deepEqual(rows,[{tenant_id:'tenant',logged_in_count:1,active_sessions:1},{tenant_id:null,logged_in_count:1,active_sessions:1}]);
 });
});
