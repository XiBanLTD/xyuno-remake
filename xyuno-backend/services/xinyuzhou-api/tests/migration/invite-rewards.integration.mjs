import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
// Batch 2 (B3): both sides of an invitation are rewarded by claim, as timed general credit, while the daily plan is in force.
const P=1_000_000;
test('invitations bound under the daily plan pay both sides by claim and never twice',async t=>{
 const f=await adminFixture(t,{schema:'invite_rewards'});
 for(const id of ['inv','old','one','two','three'])await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,'tenant',$2,'{}')",[id,'dev-'+id]);
 const account=id=>({id,tenant_id:'tenant',upstream_user_id:'dev-'+id,grants:['chat:text'],credential:'x'});
 let n=0;
 const call=(id,method,path,body={})=>f.product.handle({account:account(id),method,path:'/api/v1'+path,url:new URL('http://local/api/v1'+path),body,requestId:method==='GET'?undefined:'inv-req-'+(++n)});
 const code=(await call('inv','GET','/growth/invite')).code;
 await f.call('/invite-policy',{method:'POST',who:f.root,body:{tenant_id:'tenant',bind_reward:3*P,conversation_reward:5*P,enabled:true}});
 const timed=async id=>Number((await f.db.query("SELECT coalesce(sum(remaining),0) n FROM invite_rewards_billing.timed_grants WHERE user_id=$1 AND reason='invite_reward'",['dev-'+id])).rows[0].n);
 const wallet=async id=>Number((await f.billing.wallet({tenant_id:'tenant',upstream_user_id:'dev-'+id})).balance);
 await t.test('before the daily plan nothing changes: the binding pays the inviter at once',async()=>{
  const bound=await call('old','POST','/growth/invite/bind',{code});
  assert.equal(bound.awarded_to_inviter,3*P);
  assert.equal(await wallet('inv'),3*P);
  const snapshot=(await f.db.query("SELECT reward_snapshot s FROM product_invites WHERE account_id='old'")).rows[0].s;
  assert.equal(snapshot.delivery,undefined);
  assert.equal((await call('inv','GET','/growth/invite')).pending,undefined);
  await assert.rejects(call('inv','POST','/growth/invite/claim',{all:false}),{code:'invalid_invitation'});
 });
 await f.call('/benefits',{method:'POST',who:f.root,body:{expected_revision:0,daily_plan:true,opening:0,daily:20,free_rounds:20,tiers:[]}});
 await t.test('under the daily plan the binding pays nobody yet and both sides can claim',async()=>{
  const bound=await call('one','POST','/growth/invite/bind',{code});
  assert.equal(bound.awarded_to_inviter,0);
  assert.equal(await wallet('inv'),3*P,'no immediate credit');
  const snapshot=(await f.db.query("SELECT reward_snapshot s FROM product_invites WHERE account_id='one'")).rows[0].s;
  assert.deepEqual([snapshot.delivery,snapshot.bind_reward,snapshot.invitee_reward,snapshot.conversation_reward],['claim_timed',3*P,3*P,5*P]);
  assert.equal((await call('inv','GET','/growth/invite')).pending.claimable_amount,String(3*P));
  assert.equal((await call('one','GET','/growth/invite')).pending.claimable_amount,String(3*P));
  assert.deepEqual([(await call('one','GET','/growth/invite')).pending.registration_pending,(await call('inv','GET','/growth/invite')).pending.registration_pending],[String(3*P),'0'],'only the invited side is owed a registration reward');
  const inviter=await call('inv','POST','/growth/invite/claim',{all:true});
  assert.deepEqual([inviter.claimed,inviter.awarded,inviter.remaining],[true,3*P,'0']);
  assert.ok(inviter.expires_at);
  assert.equal(await timed('inv'),3*P);
  assert.equal(await wallet('inv'),3*P,'the permanent balance is untouched');
  assert.deepEqual(await call('inv','POST','/growth/invite/claim',{all:true}),{claimed:false,awarded:0},'nothing is paid twice');
  assert.equal((await call('inv','GET','/growth/invite')).pending,undefined);
  const invitee=await call('one','POST','/growth/invite/claim',{all:true});
  assert.equal(invitee.awarded,3*P);assert.equal(await timed('one'),3*P);
  assert.equal(Number((await f.db.query("SELECT count(*) n FROM product_invite_payouts")).rows[0].n),2);
  assert.equal(Number((await f.db.query("SELECT count(*) n FROM product_invite_payouts WHERE beneficiary='inv' AND invited='one' AND stage='bind'")).rows[0].n),1);
 });
 await t.test('the timed holding limit cuts a claim and keeps the rest owed',async()=>{
  await f.call('/benefits',{method:'POST',who:f.root,body:{expected_revision:1,daily_plan:true,opening:0,daily:20,free_rounds:20,tiers:[],
   rewards:{sources:{registration:{bucket:'general'},checkin:{bucket:'timed_general'}},limits:{timed:{limit:9999,overflow:'partial'},timed_general:{limit:4,overflow:'partial'}}}}});
  await call('two','POST','/growth/invite/bind',{code});await call('three','POST','/growth/invite/bind',{code});
  assert.equal((await call('inv','GET','/growth/invite')).pending.claimable_amount,String(6*P));
  const first=await call('inv','POST','/growth/invite/claim',{all:true});
  assert.deepEqual([first.awarded,first.remaining],[1*P,String(5*P)],'3 points are already held; room for 1 point');
  const full=await call('inv','POST','/growth/invite/claim',{all:true}).catch(e=>e);
  assert.equal(full.code,'timed_balance_limit');
  assert.equal((await call('inv','GET','/growth/invite')).pending.claimable_amount,String(5*P),'the rest stays owed');
  const parts=(await f.db.query("SELECT invited,amount::int a FROM product_invite_payouts WHERE beneficiary='inv' AND stage='bind' ORDER BY created_at,invited")).rows;
  assert.deepEqual(parts.map(r=>r.a).reduce((x,y)=>x+y,0),4*P);
 });
});
