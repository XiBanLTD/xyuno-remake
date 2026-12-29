import test from 'node:test';
import assert from 'node:assert/strict';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {walletCluster,billingCalls} from '../helpers/wallet-db.mjs';
// Batch 2 (D2) billing v6, v7: free balance, timed batches and the 04:00 reward day. The migrations only append.
const existing=['adjust','reserve','finish','reconcile','wallet_view','immutable_entry','immutable_snapshot'];
const definitions=async(db,schema)=>(await db.query(`SELECT p.proname,p.pronargs,md5(pg_get_functiondef(p.oid)) def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname=$1 AND p.proname=ANY($2::text[]) ORDER BY 1,2`,[schema,existing])).rows;
// Strips the clock and the generated ids so the same script can be compared across two schemas.
const normalize=value=>JSON.parse(JSON.stringify(value,(key,v)=>['created_at','updated_at','reconcile_after','entry_id','id'].includes(key)?undefined:v));
async function script(db,schema){
 const b=billingCalls(db,schema),out=[];
 await db.query(`INSERT INTO ${schema}.prices(model,mode,unit_price,max_charge) VALUES('fixed','per_success',300,200) ON CONFLICT DO NOTHING`);
 out.push(await b.adjust('u1','c1',1000,'sandbox'),await b.adjust('u1','c1',1000,'sandbox'),await b.adjust('u1','c1',999,'sandbox'));
 out.push(await b.adjust('u1','d1',-100,'spend'),await b.adjust('u1','d2',-5000,'spend'),await b.adjust('u1','c2',0,'zero'));
 const res=(u,id,m='fixed')=>b.call('reserve',['t',u,id,'fp:'+id,m,0,'user','']);
 const fin=(u,id,outcome,why='')=>b.call('finish',['t',u,id,outcome,null,null,null,why]);
 out.push(await res('u1','r1'),await res('u1','r1'),await b.call('reserve',['t','u1','r1','other','fixed',0,'user','']));
 out.push(await fin('u1','r1','success'),await fin('u1','r1','success'),await fin('u1','r1','failed'));
 out.push(await res('u1','r2'),await fin('u1','r2','failed','x'),await res('u1','r3'),await fin('u1','r3','unknown'));
 await db.query(`UPDATE ${schema}.executions SET reconcile_after=now()-interval '1 hour' WHERE request_id='r3'`);
 out.push(await b.call('reconcile',[10]),await b.call('wallet_view',['t','u1']),await b.call('wallet_view',['t','nobody']));
 out.push((await db.query(`SELECT balance::text,held::text FROM ${schema}.wallets ORDER BY user_id`)).rows);
 out.push((await db.query(`SELECT operation_id,kind,amount::text,held_change::text,reason FROM ${schema}.entries ORDER BY id`)).rows);
 return normalize(out);
}
test('billing v6 and v7 append to a populated v5 database and to an empty one',async t=>{
 const c=walletCluster(t),{db}=c;
 await t.test('a v5 database with data upgrades without changing rows or the existing functions',async()=>{
  const versions=await c.schema('bill_up',5);
  assert.ok(versions.length>=7);
  const b=billingCalls(db,'bill_up');
  await db.query("INSERT INTO bill_up.prices(model,mode,unit_price,max_charge) VALUES('fixed','per_success',300,200)");
  await b.adjust('u1','seed',5000,'sandbox');await b.adjust('u2','seed',700,'sandbox');
  await b.call('reserve',['t','u1','r1','fp','fixed',0,'user','']);
  const snapshot=async()=>({wallets:(await db.query('SELECT tenant_id,user_id,balance::text,held::text FROM bill_up.wallets ORDER BY 1,2')).rows,
   entries:(await db.query('SELECT id::text,operation_id,kind,amount::text,held_change::text,reason,metadata,created_at FROM bill_up.entries ORDER BY id')).rows,
   executions:(await db.query('SELECT request_id,status,reserved::text,charged::text FROM bill_up.executions ORDER BY 1')).rows});
  const before=await snapshot(),functions=await definitions(db,'bill_up');
  assert.equal(functions.length,existing.length);
  await db.transaction(cc=>applyMigrations(cc,'bill_up',versions));
  assert.deepEqual(await snapshot(),before);
  assert.deepEqual(await definitions(db,'bill_up'),functions,'the existing functions are not redefined');
  const zero=(await db.query(`SELECT count(*)::int n FROM bill_up.wallets WHERE free_balance=0 AND free_held=0`)).rows[0].n;
  assert.equal(zero,2);
  const entry=(await db.query(`SELECT count(*)::int n FROM bill_up.entries WHERE free_amount=0 AND free_held_change=0 AND timed_amount=0
   AND timed_held_change=0 AND timed_general_amount=0 AND timed_general_held_change=0`)).rows[0].n;
  assert.equal(entry,before.entries.length);
  await db.transaction(cc=>applyMigrations(cc,'bill_up',versions));
  assert.deepEqual(await snapshot(),before);
  assert.equal((await db.query("SELECT count(*)::int n FROM bill_up.__xyuno_migrations WHERE component='billing'")).rows[0].n,versions.length);
 });
 await t.test('an empty database installs every version',async()=>{
  const versions=await c.schema('bill_new');
  assert.equal((await db.query("SELECT count(*)::int n FROM bill_new.__xyuno_migrations WHERE component='billing'")).rows[0].n,versions.length);
  assert.equal((await db.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='bill_new' AND tablename='timed_grants'")).rows[0].n,1);
 });
 await t.test('the existing ledger functions behave the same before and after the upgrade',async()=>{
  await c.schema('bill_old',5);await c.schema('bill_latest');
  const old=await script(db,'bill_old'),latest=await script(db,'bill_latest');
  assert.deepEqual(latest,old);
  assert.ok(JSON.stringify(old).includes('idempotency_conflict')&&JSON.stringify(old).includes('insufficient_balance'));
  const view=await billingCalls(db,'bill_latest').call('wallet_view',['t','u1']);
  assert.deepEqual(Object.keys(view).sort(),['available','balance','currency','held','units_per_point'],'wallet_view keeps its shape');
 });
});
test('reward day and reset follow Beijing 04:00',async t=>{
 const c=walletCluster(t),{db}=c;
 await c.schema('bill_day');
 const day=async at=>(await db.query("SELECT bill_day.reward_day($1::timestamptz)::text d,bill_day.next_reset($1::timestamptz) r",[at])).rows[0];
 await t.test('03:59:59 still belongs to the previous day, 04:00:00 starts a new one',async()=>{
  // 2026-12-30 03:59:59 Beijing = 2026-12-29 19:59:59 UTC
  const before=await day('2026-12-29T19:59:59Z'),at=await day('2026-12-29T20:00:00Z'),late=await day('2026-12-30T19:59:59Z'),next=await day('2026-12-30T20:00:00Z');
  assert.equal(before.d,'2026-12-29');assert.equal(at.d,'2026-12-30');assert.equal(late.d,'2026-12-30');assert.equal(next.d,'2026-12-31');
  assert.equal(before.r.toISOString(),'2026-12-29T20:00:00.000Z');assert.equal(at.r.toISOString(),'2026-12-30T20:00:00.000Z');
 });
 await t.test('midday and midnight Beijing',async()=>{
  assert.equal((await day('2026-12-30T04:00:00Z')).d,'2026-12-30');
  assert.equal((await day('2026-12-29T16:00:00Z')).d,'2026-12-29','00:00 Beijing is before 04:00');
  assert.equal((await day('2026-12-31T16:30:00Z')).d,'2026-12-31','00:30 on Jan 1 Beijing belongs to Dec 31');
 });
});
test('permanent free balance and timed batches',async t=>{
 const c=walletCluster(t),{db}=c,s='bill_free';
 await c.schema(s);
 const b=billingCalls(db,s);
 await t.test('adjust_free credits, replays, conflicts and refuses to overspend',async()=>{
  const first=await b.adjustFree('f1','g1',500,'gift',{k:1});
  assert.equal(first.ok,true);assert.equal(first.free_balance,500);assert.equal(first.balance,0);
  assert.equal((await b.adjustFree('f1','g1',500,'gift',{k:1})).replay,true);
  assert.equal((await b.adjustFree('f1','g1',501,'gift',{k:1})).code,'idempotency_conflict');
  assert.equal((await b.adjust('f1','g1',500,'gift',{k:1})).code,'idempotency_conflict','the same id cannot also post to the general balance');
  assert.equal((await b.adjust('f1','g2',100,'sandbox')).balance,100);
  assert.equal((await b.adjustFree('f1','g2',100,'sandbox')).code,'idempotency_conflict');
  assert.equal((await b.adjustFree('f1','d1',-200,'spend')).free_balance,300);
  assert.equal((await b.adjustFree('f1','d2',-301,'spend')).code,'insufficient_balance');
  assert.equal((await b.adjustFree('f1','big',9_000_000_000_000_000,'x')).code,'balance_limit');
  assert.equal((await b.adjustFree('f1','z',0,'x')).code,'invalid_billing_operation');
  assert.deepEqual(await b.row('f1'),{balance:'100',held:'0',free_balance:'300',free_held:'0'});
  const entry=(await db.query(`SELECT amount::text a,free_amount::text f FROM ${s}.entries WHERE operation_id='adjust:g1'`)).rows[0];
  assert.deepEqual(entry,{a:'0',f:'500'});
 });
 await t.test('issue_timed writes a batch that ends at the next 04:00 and replays by operation',async()=>{
  const r=await b.issue('t1','claim:1',2_000_000,'general');
  assert.equal(r.ok,true);assert.equal(r.granted,2_000_000);
  const batch=(await db.query(`SELECT issued_at,expires_at,bucket,remaining::text FROM ${s}.timed_grants WHERE id=$1`,[r.batch_id])).rows[0];
  const reset=(await db.query(`SELECT ${s}.next_reset($1::timestamptz) r`,[batch.issued_at])).rows[0].r;
  assert.equal(batch.expires_at.toISOString(),reset.toISOString());
  assert.equal(batch.bucket,'general');
  const again=await b.issue('t1','claim:1',2_000_000,'general');
  assert.equal(again.replay,true);assert.equal(again.batch_id,r.batch_id);
  assert.equal((await b.issue('t1','claim:1',2_000_001,'general')).code,'idempotency_conflict');
  assert.equal((await b.issue('t1','claim:1',2_000_000,'free')).code,'idempotency_conflict');
  assert.equal((await b.issue('t1','claim:1',2_000_000,'general',{meta:{a:1}})).code,'idempotency_conflict');
  await b.adjust('t1','used-id',10,'sandbox');
  assert.equal((await b.issue('t1','used-id',10,'general')).code,'idempotency_conflict','an id used by adjust cannot issue a batch');
  const view=await b.view('t1');
  assert.equal(view.timed_general.available,2_000_000);assert.equal(view.timed_free.available,0);
  assert.equal(view.timed_general.next_expiry.available,2_000_000);
  assert.equal((await db.query(`SELECT timed_general_amount::text g,timed_amount::text f FROM ${s}.entries WHERE operation_id='adjust:claim:1'`)).rows[0].g,'2000000');
 });
 await t.test('the holding limit cuts or refuses and counts the held part',async()=>{
  const opts={limit:5_000_000};
  assert.equal((await b.issue('t2','a',3_000_000,'free',opts)).granted,3_000_000);
  const cut=await b.issue('t2','b',4_000_000,'free',opts);
  assert.equal(cut.ok,true);assert.equal(cut.granted,2_000_000);
  assert.equal((await b.issue('t2','c',1,'free',opts)).code,'timed_balance_limit');
  assert.equal((await b.issue('t2','d',1,'general',{...opts})).granted,1,'the other bucket has its own limit');
  const refused=await b.issue('t3','a',6_000_000,'free',{...opts,partial:false});
  assert.equal(refused.code,'timed_balance_limit');
  assert.equal((await db.query(`SELECT count(*)::int n FROM ${s}.timed_grants WHERE user_id='t3'`)).rows[0].n,0);
  const quantum=await b.issue('t4','a',2_500_000,'general',{limit:2_400_000,quantum:1_000_000});
  assert.equal(quantum.granted,2_000_000,'rounded down to whole points');
  assert.equal((await b.issue('t5','a',1,'bad')).code,'invalid_billing_operation');
 });
 await t.test('expiry removes unheld remainder, keeps the held part and is recorded once',async()=>{
  const r=await b.issue('e1','a',1_000_000,'free'),r2=await b.issue('e1','b',500_000,'general');
  await db.query(`UPDATE ${s}.timed_grants SET issued_at=now()-interval '2 days',expires_at=now()-interval '1 minute',held=300000 WHERE id=$1`,[r.batch_id]);
  await db.query(`UPDATE ${s}.timed_grants SET issued_at=now()-interval '2 days',expires_at=now()-interval '1 minute' WHERE id=$1`,[r2.batch_id]);
  const swept=await b.call('sweep_timed',[10]);
  assert.equal(swept.expired,2);
  const rows=(await db.query(`SELECT id,remaining::text,held::text FROM ${s}.timed_grants WHERE user_id='e1' ORDER BY id`)).rows;
  assert.deepEqual(rows.map(x=>[x.remaining,x.held]),[['300000','300000'],['0','0']]);
  const view=await b.view('e1');
  assert.equal(view.timed_free.available,0);assert.equal(view.timed_free.held,300000);assert.equal(view.timed_general.available,0);
  assert.equal((await b.call('sweep_timed',[10])).expired,0);
  const entries=(await db.query(`SELECT kind,amount::text a,timed_amount::text f,timed_general_amount::text g,reason FROM ${s}.entries WHERE operation_id LIKE 'expire:%' AND user_id='e1' ORDER BY id`)).rows;
  assert.deepEqual(entries,[{kind:'debit',a:'0',f:'-700000',g:'0',reason:'point_expiry'},{kind:'debit',a:'0',f:'0',g:'-500000',reason:'point_expiry'}]);
  assert.equal((await b.issue('e1','later',1,'free')).ok,true,'a new batch after expiry is accepted');
 });
 await t.test('an immutable ledger rejects updates of entries made by the new functions',async()=>{
  await assert.rejects(db.query(`UPDATE ${s}.entries SET free_amount=1 WHERE operation_id='adjust:g1'`),/append-only/);
 });
});
