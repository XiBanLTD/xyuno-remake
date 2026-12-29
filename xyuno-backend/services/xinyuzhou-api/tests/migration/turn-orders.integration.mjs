import test from 'node:test';
import assert from 'node:assert/strict';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {walletCluster,billingCalls} from '../helpers/wallet-db.mjs';
// Batch 2 (D1) billing v8: operator price versions and turn orders with frozen prices.
const P=1_000_000;
const M=x=>Math.round(x*P);
function turns(db,s){
 const b=billingCalls(db,s);
 return {...b,
  reserve:(u,key,{op='turn',intent='i1',model='m1',price=0,free=0,limit=0,day=null,quota=null,ttl=1200,account='acct-'+u,req=key,t='t'}={})=>
   b.call('turn_reserve',[t,u,account,'turn:'+key,intent,op,model,3,7,price,free,limit,day,quota,ttl,req]),
  settle:key=>b.call('turn_settle',['turn:'+key]),release:(key,why='failed')=>b.call('turn_release',['turn:'+key,why]),
  order:async key=>(await db.query(`SELECT * FROM ${s}.chat_turns WHERE action_id=$1`,['turn:'+key])).rows[0],
  grants:async u=>(await db.query(`SELECT bucket,remaining::int r,held::int h FROM ${s}.timed_grants WHERE user_id=$1 ORDER BY expires_at,id`,[u])).rows,
  grantAt:async(id,hours)=>db.query(`UPDATE ${s}.timed_grants SET expires_at=now()+make_interval(hours=>$2) WHERE id=$1`,[id,hours]),
  allocations:async key=>(await db.query(`SELECT g.bucket,a.amount::int amount,g.id::int grant_id FROM ${s}.timed_allocations a JOIN ${s}.timed_grants g ON g.id=a.grant_id WHERE a.action_id=$1 ORDER BY g.expires_at,g.id`,['turn:'+key])).rows,
 };
}
test('billing v8 appends to a populated v5 database and the existing functions stay intact',async t=>{
 const c=walletCluster(t),{db}=c;
 const versions=await c.schema('bill_v8',5);
 const b=billingCalls(db,'bill_v8');
 await b.adjust('u1','seed',9000,'sandbox');
 const before=(await db.query('SELECT count(*)::int n,max(id)::text last FROM bill_v8.entries')).rows;
 await db.transaction(cc=>applyMigrations(cc,'bill_v8',versions));
 assert.deepEqual((await db.query('SELECT count(*)::int n,max(id)::text last FROM bill_v8.entries')).rows,before);
 for(const name of ['chat_turns','purpose_prices','timed_allocations'])
  assert.equal((await db.query('SELECT count(*)::int n FROM pg_tables WHERE schemaname=$1 AND tablename=$2',['bill_v8',name])).rows[0].n,1);
});
test('turn orders freeze the quote and spend four balances in batch expiry order',async t=>{
 const c=walletCluster(t),{db}=c,s='bill_turns';
 await c.schema(s);
 const w=turns(db,s);
 async function funded(u){
  await w.adjust(u,'perm',10*P);await w.adjustFree(u,'free',M(0.5));
  // Two timed free batches and two timed general batches; the earlier expiry is issued last on purpose.
  const f2=await w.issue(u,'f2',M(1.5),'free'),f1=await w.issue(u,'f1',P,'free');
  const g2=await w.issue(u,'g2',M(0.4),'general'),g1=await w.issue(u,'g1',M(0.7),'general');
  await w.grantAt(f2.batch_id,2);await w.grantAt(f1.batch_id,1);await w.grantAt(g2.batch_id,3);await w.grantAt(g1.batch_id,1);
  return {f1:f1.batch_id,f2:f2.batch_id,g1:g1.batch_id,g2:g2.batch_id};
 }
 await t.test('a mixed order reserves earliest batches first and records its shares',async()=>{
  const ids=await funded('mix');
  const r=await w.reserve('mix','k1',{price:6*P,free:4*P,limit:M(1.5)});
  assert.equal(r.ok,true);
  const o=await w.order('k1');
  assert.deepEqual([o.state,o.price,o.free_price,o.general_share,o.free_share,o.timed_share,o.timed_general_share],
   ['reserved',String(6*P),String(4*P),String(M(1.5)),String(3*P),String(M(2.5)),String(M(1.1))]);
  assert.deepEqual((await w.allocations('k1')).map(x=>[x.grant_id,x.bucket,x.amount]),
   [[ids.f1,'free',P],[ids.g1,'general',M(0.7)],[ids.f2,'free',M(1.5)],[ids.g2,'general',M(0.4)]]);
  assert.deepEqual(await w.row('mix'),{balance:String(10*P),held:String(M(0.4)),free_balance:String(M(0.5)),free_held:String(M(0.5))});
  assert.deepEqual((await w.grants('mix')).map(x=>x.h),[P,M(0.7),M(1.5),M(0.4)]);
  const hold=(await db.query(`SELECT kind,amount::int a,held_change::int h,free_held_change::int fh,timed_held_change::int th,timed_general_held_change::int tgh FROM ${s}.entries WHERE operation_id='chat:hold:turn:k1'`)).rows[0];
  assert.deepEqual(hold,{kind:'reserve',a:0,h:M(0.4),fh:M(0.5),th:M(2.5),tgh:M(1.1)});
  const view=await w.view('mix');
  assert.equal(view.available,M(9.6));assert.equal(view.timed_free.available,0);assert.equal(view.timed_free.held,M(2.5));
  await assert.rejects(db.query(`UPDATE ${s}.chat_turns SET price=1 WHERE action_id='turn:k1'`),/immutable/);
  await assert.rejects(db.query(`DELETE FROM ${s}.chat_turns WHERE action_id='turn:k1'`),/immutable/);
  const done=await w.settle('k1');
  assert.equal(done.ok,true);assert.equal(done.order.state,'charged');
  assert.deepEqual(await w.row('mix'),{balance:String(M(9.6)),held:'0',free_balance:'0',free_held:'0'});
  assert.deepEqual(await w.grants('mix'),[{bucket:'free',r:0,h:0},{bucket:'general',r:0,h:0},{bucket:'free',r:0,h:0},{bucket:'general',r:0,h:0}]);
  const end=(await db.query(`SELECT kind,amount::int a,held_change::int h,free_amount::int fa,free_held_change::int fh,timed_amount::int ta,timed_general_amount::int tga FROM ${s}.entries WHERE operation_id='chat:end:turn:k1'`)).rows[0];
  assert.deepEqual(end,{kind:'settle',a:-M(0.4),h:-M(0.4),fa:-M(0.5),fh:-M(0.5),ta:-M(2.5),tga:-M(1.1)});
  const again=await w.settle('k1');
  assert.equal(again.replay,true);assert.deepEqual(await w.row('mix'),{balance:String(M(9.6)),held:'0',free_balance:'0',free_held:'0'});
  assert.equal((await w.release('k1')).order.state,'charged','a settled order cannot be released');
 });
 await t.test('a smaller order uses the earliest batch and only part of the next',async()=>{
  const ids=await funded('part');
  await w.reserve('part','k2',{price:3*P,free:M(1.5),limit:3*P});
  assert.deepEqual((await w.allocations('k2')).map(x=>[x.bucket,x.grant_id,x.amount]),[['free',ids.f1,P],['free',ids.f2,M(0.5)]]);
  const o=await w.order('k2');
  assert.deepEqual([o.timed_share,o.free_share,o.general_share,o.timed_general_share],[String(M(1.5)),String(M(1.5)),'0','0']);
  assert.deepEqual((await w.grants('part')).map(x=>x.h),[P,0,M(0.5),0]);
 });
 await t.test('release returns every hold and leaves every balance unchanged',async()=>{
  const ids=await funded('rel');
  const before=await w.row('rel'),gBefore=await w.grants('rel');
  await w.reserve('rel','k3',{price:6*P,free:4*P,limit:M(1.5)});
  const r=await w.release('k3','failed');
  assert.equal(r.order.state,'released');
  assert.deepEqual(await w.row('rel'),before);assert.deepEqual(await w.grants('rel'),gBefore);
  assert.equal((await w.release('k3','failed')).replay,true);
  assert.equal((await w.settle('k3')).order.state,'released','a late success after release charges nothing');
  assert.deepEqual(await w.row('rel'),before);
  assert.ok(ids.f1);
 });
 await t.test('a limit that cannot cover the general share refuses before any hold',async()=>{
  await funded('lim');
  const before=await w.row('lim');
  const r=await w.reserve('lim','k4',{price:8*P,free:4*P,limit:M(0.5)});
  assert.equal(r.ok,false);assert.equal(r.code,'free_balance_insufficient');assert.equal(r.http,402);
  assert.deepEqual(await w.row('lim'),before);
  const again=await w.reserve('lim','k4',{price:8*P,free:4*P,limit:100*P});
  assert.equal(again.ok,false);assert.equal(again.replay,true,'the refusal is a tombstone for this key');
  assert.equal((await w.order('k4')).state,'rejected');
  assert.equal((await w.reserve('lim','k4',{price:8*P,free:4*P,limit:100*P,intent:'other'})).code,'idempotency_conflict');
 });
});
test('turn replay, conflicts, concurrency and unknown results',async t=>{
 const c=walletCluster(t),{db}=c,s='bill_replay';
 await c.schema(s);
 const w=turns(db,s);
 await t.test('the same key and intent returns the original order without a second hold',async()=>{
  await w.adjust('r1','seed',5*P);
  const first=await w.reserve('r1','a',{price:2*P}),second=await w.reserve('r1','a',{price:2*P});
  assert.equal(first.replay,false);assert.equal(second.replay,true);
  assert.deepEqual(await w.row('r1'),{balance:String(5*P),held:String(2*P),free_balance:'0',free_held:'0'});
  assert.equal((await db.query(`SELECT count(*)::int n FROM ${s}.entries WHERE operation_id='chat:hold:turn:a'`)).rows[0].n,1);
  assert.equal((await w.reserve('r1','a',{price:2*P,intent:'changed'})).code,'idempotency_conflict');
  assert.equal((await w.reserve('r1','a',{price:2*P,account:'someone-else'})).code,'idempotency_conflict');
  assert.equal((await w.reserve('r2','a',{price:2*P})).code,'idempotency_conflict','an action id belongs to one owner');
 });
 await t.test('parallel submissions of one key create one order',async()=>{
  await w.adjust('r3','seed',5*P);
  const results=await Promise.all(Array.from({length:12},()=>w.reserve('r3','same',{price:P})));
  assert.equal(results.filter(r=>r.ok&&r.replay===false).length,1);
  assert.equal(results.filter(r=>r.ok&&r.replay===true).length,11);
  assert.equal((await db.query(`SELECT count(*)::int n FROM ${s}.chat_turns WHERE user_id='r3'`)).rows[0].n,1);
  assert.equal((await w.row('r3')).held,String(P));
 });
 await t.test('parallel submissions of different keys cannot overspend the balance',async()=>{
  await w.adjust('r4','seed',P);
  const results=await Promise.all(Array.from({length:10},(_,i)=>w.reserve('r4','race'+i,{price:P})));
  assert.equal(results.filter(r=>r.ok).length,1);
  assert.equal(results.filter(r=>!r.ok&&r.code==='insufficient_balance').length,9);
  assert.deepEqual(await w.row('r4'),{balance:String(P),held:String(P),free_balance:'0',free_held:'0'});
  const winner='race'+results.findIndex(r=>r.ok);
  const done=await Promise.all([w.settle(winner),w.release(winner),w.settle(winner),w.release(winner)]);
  assert.ok(done.every(r=>r.ok));
  const finalState=(await w.order(winner)).state;
  assert.ok(['charged','released'].includes(finalState));
  const row=await w.row('r4');
  assert.equal(row.held,'0');assert.equal(row.balance,finalState==='charged'?'0':String(P),'exactly one decision took effect');
 });
 await t.test('an order whose result is unknown is released at its deadline without a charge',async()=>{
  await w.adjust('r5','seed',5*P);await w.issue('r5','tg',2*P,'general');
  await w.reserve('r5','u1',{price:P,ttl:30});await w.reserve('r5','u2',{price:3*P,ttl:30});await w.reserve('r5','u3',{price:P,ttl:3600});
  assert.equal((await w.call('turn_reconcile',[10])).released,0,'nothing is due yet');
  await db.query(`UPDATE ${s}.chat_turns SET deadline=now()-interval '1 second' WHERE action_id IN ('turn:u1','turn:u2')`);
  assert.equal((await w.call('turn_reconcile',[10])).released,2);
  assert.equal((await w.call('turn_reconcile',[10])).released,0);
  assert.deepEqual(await w.row('r5'),{balance:String(5*P),held:String(P),free_balance:'0',free_held:'0'},'only the order that is still live keeps its hold');
  assert.equal((await w.order('u1')).state,'released');assert.equal((await w.order('u1')).reason,'unconfirmed');
  assert.equal((await w.order('u3')).state,'reserved');
  const entry=(await db.query(`SELECT kind,amount::int a FROM ${s}.entries WHERE operation_id='chat:end:turn:u1'`)).rows[0];
  assert.deepEqual(entry,{kind:'release',a:0});
  assert.equal((await w.settle('u1')).order.state,'released');
  assert.equal((await w.row('r5')).balance,String(5*P),'the late success is not charged');
 });
 await t.test('a running task defers its order, never past 24 hours',async()=>{
  await w.adjust('r6','seed',5*P);
  await w.reserve('r6','d1',{price:P,ttl:30});
  await db.query(`UPDATE ${s}.chat_turns SET deadline=now()-interval '1 second' WHERE action_id='turn:d1'`);
  const deferred=await w.call('turn_defer',['turn:d1',600]);
  assert.equal(deferred.ok,true);
  assert.equal((await w.call('turn_reconcile',[10])).released,0);
  await w.call('turn_defer',['turn:d1',86400]);
  const o=await db.query(`SELECT deadline<=created_at+interval '24 hours' ok FROM ${s}.chat_turns WHERE action_id='turn:d1'`);
  assert.equal(o.rows[0].ok,true);
  assert.equal((await w.call('turn_defer',['turn:missing',60])).code,'turn_not_found');
  assert.equal((await w.call('turn_defer',['turn:d1',0])).code,'invalid_billing_operation');
 });
 await t.test('invalid input is refused before anything is written',async()=>{
  assert.equal((await w.reserve('r7','x',{price:-1})).code,'invalid_billing_operation');
  assert.equal((await w.reserve('r7','x',{price:0,free:5})).code,'invalid_billing_operation');
  assert.equal((await w.reserve('r7','x',{op:'nope'})).code,'invalid_billing_operation');
  assert.equal((await w.reserve('r7','x',{price:P,quota:0,day:'2026-12-30'})).code,'invalid_billing_operation');
  assert.equal((await db.query(`SELECT count(*)::int n FROM ${s}.chat_turns WHERE user_id='r7'`)).rows[0].n,0);
 });
});
test('FREE daily quota counts accepted and running turns and resets with the reward day',async t=>{
 const c=walletCluster(t),{db}=c,s='bill_quota';
 await c.schema(s);
 const w=turns(db,s);
 const free=(u,key,day,quota=3)=>w.reserve(u,key,{model:'qwen3.7-plus',day,quota});
 await t.test('the limit is reached after three turns and a failure gives one back',async()=>{
  const day='2026-12-30';
  for(const k of ['a','b','c'])assert.equal((await free('q1',k,day)).order.state,'free');
  const denied=await free('q1','d',day);
  assert.equal(denied.ok,false);assert.equal(denied.code,'free_daily_limit');assert.equal(denied.http,409);
  assert.equal((await w.order('d')).state,'rejected');
  assert.equal((await free('q1','d',day)).replay,true);
  assert.equal((await w.settle('a')).order.state,'free');
  assert.equal((await w.release('b','failed')).order.state,'released');
  assert.equal((await free('q1','e',day)).ok,true,'the failed turn does not count');
  assert.equal((await free('q1','f',day)).code,'free_daily_limit');
  assert.equal((await free('q2','g',day)).ok,true,'other accounts have their own count');
 });
 await t.test('a new reward day starts from zero',async()=>{
  assert.equal((await free('q1','next1','2026-12-31')).ok,true);
  assert.equal((await free('q1','next2','2026-12-31',1)).code,'free_daily_limit');
 });
 await t.test('an unknown free turn past its deadline is released and stops counting',async()=>{
  await free('q3','u1','2026-12-30',1);
  await db.query(`UPDATE ${s}.chat_turns SET deadline=now()-interval '1 second' WHERE action_id='turn:u1'`);
  assert.equal((await w.call('turn_reconcile',[10])).released,1);
  assert.equal((await w.order('u1')).state,'released');
  assert.equal((await free('q3','u2','2026-12-30',1)).ok,true);
 });
});
