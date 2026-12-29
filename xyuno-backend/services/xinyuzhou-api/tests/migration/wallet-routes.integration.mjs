import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
// Batch 2 (D3): the wallet routes are product routes; they answer on the request's connection.
const P=1_000_000;
test('wallet routes answer through the product service, with and without a published plan',async t=>{
 const f=await adminFixture(t,{schema:'wallet_routes'});
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('w1','tenant','dev-w1','{}'),('w2','tenant','dev-w2','{}')");
 const account=id=>({id,tenant_id:'tenant',upstream_user_id:'dev-'+id,grants:['chat:text'],credential:'x'});
 let n=0;
 const call=(id,method,path,{body={},key}={})=>f.product.handle({account:account(id),method,path:'/api/v1'+path.split('?')[0],url:new URL('http://local/api/v1'+path),body,requestId:key??(method==='GET'?undefined:'req-'+(++n)+'-'+id)});
 await t.test('before anything is published the views are empty and the daily plan is off',async()=>{
  const sources=await call('w1','GET','/wallet/sources');
  assert.equal(sources.available,'0');assert.equal(sources.daily_plan,false);assert.equal(sources.daily_free,null);
  assert.equal((await call('w1','GET','/chat-turns/quotes')).items.length,0);
  await assert.rejects(call('w1','POST','/growth/checkin'),{code:'reward_unavailable'});
  await assert.rejects(call('w1','GET','/points/daily-tasks'),{code:'reward_unavailable'});
  assert.deepEqual((await call('w1','GET','/wallet/entries')).items,[]);
  assert.equal((await call('w1','GET','/chat-turn-cards')).items.length,0);
  await assert.rejects(call('w1','GET','/wallet/sources?view=bogus'),{code:'invalid_field'});
  await assert.rejects(call('w1','GET','/wallet/entries?category=bogus'),{code:'invalid_field'});
  await assert.rejects(call('w1','GET','/chat-turns/quotes?model=bad%20model'),{code:'invalid_field'});
  await assert.rejects(call('w1','GET','/chat-turns/nothing'),{code:'not_found'});
 });
 await t.test('with the daily plan published the player checks in and reads the views',async()=>{
  await f.call('/benefits',{method:'POST',who:f.root,body:{expected_revision:0,daily_plan:true,opening:0,daily:20,free_rounds:2,tiers:[]}});
  const sources=await call('w1','GET','/wallet/sources');
  assert.deepEqual([sources.daily_plan,sources.daily_free.limit,sources.daily_free.remaining],[true,2,2]);
  const receipt=await call('w1','POST','/growth/checkin');
  assert.deepEqual([receipt.replay,receipt.points,receipt.kind],[false,20,'daily']);
  assert.equal(receipt.daily_free.signed_in,true);
  assert.equal((await call('w1','POST','/growth/checkin')).replay,true);
  const state=await call('w1','GET','/growth/checkin');
  assert.deepEqual([state.signed_in,state.items.length,state.policy.reset_time],[true,1,'04:00']);
  assert.equal((await call('w1','GET','/wallet/sources')).timed_general_available,'20');
  assert.equal((await call('w1','GET','/points/timed-rewards')).general.available,'20');
  assert.deepEqual(await call('w1','GET','/points/daily-tasks'),{items:[],daily_plan:true});
  const ledger=await call('w1','GET','/wallet/entries?view=timeline&limit=5');
  assert.ok(ledger.items.some(row=>row.reason==='daily_checkin'&&row.category==='reward'&&row.timed_general_amount==='20'));
  const reward=await call('w1','GET','/wallet/entries?category=reward');
  assert.ok(reward.items.every(row=>row.category==='reward'));
  assert.deepEqual((await call('w1','GET','/points/membership-daily-claims')).status,'ineligible');
  await assert.rejects(call('w1','POST','/points/membership-daily-claims',{body:{business_day:state.business_day}}),{code:'membership_required'});
  assert.equal((await call('w1','GET','/wallet/profile')).uid,'w1');
  assert.equal((await call('w1','GET','/points/first-recharge-record')).item,null);
 });
 await t.test('free turns are ordered through the model quote and another account cannot read them',async()=>{
  const quotes=await call('w1','GET','/chat-turns/quotes?model=qwen3.7-plus');
  assert.equal(quotes.items[0].daily_free.remaining,2);
  const order=await f.billing.wallets.turns.admit(account('w1'),{kind:'turn',key:'free-1',model:'qwen3.7-plus'});
  assert.equal(order.state,'free');
  assert.equal((await call('w1','GET','/chat-turns/free-1')).action_id,order.action_id);
  await assert.rejects(call('w2','GET','/chat-turns/free-1'),{code:'not_found'});
  assert.equal((await call('w1','GET','/wallet/sources')).daily_free.used,1);
 });
});
