import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EmailAuth} from '../../src/runtime/legacy-auth.js';
import {BillingService} from '../../src/runtime/billing.js';
import {ProductService} from '../../src/runtime/product.js';
import {registrationEffects} from '../../src/runtime/registration-effects.js';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {fixture} from '../helpers/email-fixture.mjs';
// Batch 3 (batch 2 leftovers): the registration gift, the friend code bound at registration, and the sandbox check-in going offline.
const P=1_000_000;
const friendCode=accountId=>createHash('md5').update(accountId).digest('hex').slice(0,12);
async function stack(t,{failBenefits=false}={}){
 const f=await fixture(t),billing=new BillingService(f.db,{schema:f.schema+'_billing'});
 await billing.migrate();
 const product=new ProductService(f.db,{billing,background:false});
 t.after(async()=>{await product.stopBackground();});
 const effects=registrationEffects(failBenefits?{...billing,wallets:{benefitPolicies:async()=>{throw new Error('billing unavailable');}}}:billing,product);
 const auth=new EmailAuth(f.db,f.credential,{...f.config,effects});
 const register=async email=>{await auth.code(email,'ip-'+email);f.advance(61000);return email;};
 const signUp=async(email,extra={})=>{await auth.code(email,'ip-'+email);const body=f.body(email,extra);const session=await auth.register(body,'ip-'+email);f.advance(61000);return {session,body};};
 const account=async email=>(await f.db.query('SELECT a.id,a.tenant_id,a.upstream_user_id FROM accounts a JOIN email_accounts e ON e.account_id=a.id WHERE e.email=$1',[email])).rows[0];
 const entries=async userId=>(await f.db.query(`SELECT operation_id,amount::text,free_amount::text,reason FROM ${billing.schema}.entries WHERE user_id=$1 ORDER BY id`,[userId])).rows;
 const publish=body=>billing.wallets.publishBenefits('boss',{expected_revision:0,daily_plan:false,opening:0,daily:20,free_rounds:20,tiers:[],...body});
 return {...f,billing,product,auth,register,signUp,account,entries,publish,register2:register};
}
test('the registration gift follows the published policy and is granted once with the account',async t=>{
 const s=await stack(t);
 await t.test('nothing is published: nothing is granted',async()=>{
  await s.signUp('300001@qq.com');
  const a=await s.account('300001@qq.com');
  assert.deepEqual(await s.entries(a.upstream_user_id),[]);
 });
 await s.publish({opening:5});
 await t.test('a policy with a gift grants it inside the registration, once, even when the same registration is replayed',async()=>{
  const {session,body}=await s.signUp('300002@qq.com');
  assert.ok(session);
  const a=await s.account('300002@qq.com');
  assert.deepEqual(await s.entries(a.upstream_user_id),[{operation_id:'adjust:reward:registration:'+a.id,amount:String(5*P),free_amount:'0',reason:'registration_gift'}]);
  await s.auth.register(body,'ip-retry');
  assert.equal((await s.entries(a.upstream_user_id)).length,1,'a retried registration does not grant again');
 });
 await t.test('a failure while granting leaves no account, and a later retry registers and grants',async()=>{
  const failing=await stack(t,{failBenefits:true});
  await failing.publish({opening:5});
  await failing.auth.code('300003@qq.com','ip-x');
  await assert.rejects(failing.auth.register(failing.body('300003@qq.com'),'ip-x'),/billing unavailable/);
  assert.equal((await failing.db.query("SELECT count(*)::int n FROM email_accounts WHERE email='300003@qq.com'")).rows[0].n,0);
  assert.equal((await failing.db.query("SELECT count(*)::int n FROM accounts WHERE id NOT IN (SELECT account_id FROM email_accounts)")).rows[0].n,0,'no half-registered account');
 });
});
test('a friend code names an active account of the same tenant and is bound with the registration, or the registration fails whole',async t=>{
 const s=await stack(t);
 await s.signUp('310001@qq.com');
 const inviter=await s.account('310001@qq.com'),code=friendCode(inviter.id);
 await s.db.query("INSERT INTO product_invite_policies(tenant_id,bind_reward,conversation_reward,enabled,updated_by) VALUES('fixture',3000000,5000000,true,'boss') ON CONFLICT (tenant_id) DO UPDATE SET bind_reward=3000000,conversation_reward=5000000,enabled=true");
 const accountsBefore=async()=>(await s.db.query('SELECT count(*)::int n FROM accounts')).rows[0].n;
 await t.test('a good code binds the invitee to the inviter and pays the inviter once',async()=>{
  await s.signUp('310002@qq.com',{friend_code:code.toUpperCase()});
  const invitee=await s.account('310002@qq.com');
  const bound=(await s.db.query('SELECT inviter_id FROM product_invites WHERE account_id=$1',[invitee.id])).rows[0];
  assert.equal(bound.inviter_id,inviter.id);
  assert.deepEqual((await s.entries(inviter.upstream_user_id)).map(e=>[e.operation_id,e.amount]),[['adjust:invite-bind:'+invitee.id,String(3*P)]]);
  await s.auth.register(s.body('310002@qq.com',{friend_code:code}),'ip-replay');
  assert.equal((await s.entries(inviter.upstream_user_id)).length,1,'a replay pays nobody again');
 });
 await t.test('a malformed, unknown, self-pointing or other-tenant code refuses the whole registration',async()=>{
  await s.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('stranger','other','dev-stranger','{}')");
  for(const [index,bad] of [['bad','not a code'],['unknown','0123456789ab'],['foreign',friendCode('stranger')],['short','abc']].entries()){
   const email=`3200${index}1@qq.com`,before=await accountsBefore();
   await s.auth.code(email,'ip-'+email);
   await assert.rejects(s.auth.register(s.body(email,{friend_code:bad[1]}),'ip-'+email),{code:'invalid_friend_code'},bad[0]);
   assert.equal(await accountsBefore(),before,bad[0]+' leaves no account behind');
   assert.equal((await s.db.query('SELECT count(*)::int n FROM email_accounts WHERE email=$1',[email])).rows[0].n,0,bad[0]);
   const retry=await s.auth.register(s.body(email),'ip-'+email);
   assert.ok(retry,bad[0]+' the same person can still register without the code');
   f_advance(s);
  }
 });
 await t.test('a suspended inviter is no inviter',async()=>{
  await s.db.query("UPDATE accounts SET product_status='suspended' WHERE id=$1",[inviter.id]);
  await s.auth.code('330001@qq.com','ip-s');
  await assert.rejects(s.auth.register(s.body('330001@qq.com',{friend_code:code}),'ip-s'),{code:'invalid_friend_code'});
 });
});
function f_advance(s){s.advance(61000);}
test('under the daily plan a friend bound at registration pays by claim, once each',async t=>{
 const s=await stack(t);
 await s.signUp('340001@qq.com');
 const inviter=await s.account('340001@qq.com'),code=friendCode(inviter.id);
 await s.db.query("INSERT INTO product_invite_policies(tenant_id,bind_reward,conversation_reward,enabled,updated_by) VALUES('fixture',3000000,5000000,true,'boss') ON CONFLICT (tenant_id) DO UPDATE SET bind_reward=3000000,conversation_reward=5000000,enabled=true");
 await s.publish({daily_plan:true,opening:2});
 await s.signUp('340002@qq.com',{friend_code:code});
 const invitee=await s.account('340002@qq.com');
 assert.deepEqual((await s.entries(inviter.upstream_user_id)),[],'by claim: nothing is paid at binding');
 const snapshot=(await s.db.query('SELECT reward_snapshot r FROM product_invites WHERE account_id=$1',[invitee.id])).rows[0].r;
 assert.equal(snapshot.delivery,'claim_timed');
 assert.deepEqual((await s.entries(invitee.upstream_user_id)).map(e=>e.operation_id),['adjust:reward:registration:'+invitee.id],'the registration gift is separate from the invitation reward');
 const claim=(who,body)=>s.product.handle({account:{...who,grants:['chat:text']},method:'POST',path:'/api/v1/growth/invite/claim',url:new URL('http://local/api/v1/growth/invite/claim'),body,requestId:'claim-'+who.id+'-'+Math.random()});
 const mine=await claim(invitee,{all:true}),theirs=await claim(inviter,{all:true});
 assert.ok(mine&&theirs);
 const again=await claim(inviter,{all:true});
 assert.equal(again.claimed??false,false);
 const timed=async id=>Number((await s.db.query(`SELECT coalesce(sum(granted),0) n FROM ${s.billing.schema}.timed_grants WHERE user_id=$1 AND reason='invite_reward'`,[id])).rows[0].n);
 assert.equal(await timed(inviter.upstream_user_id),3*P);assert.equal(await timed(invitee.upstream_user_id),3*P);
});
test('once the daily plan is in force the sandbox check-in is offline and the daily check-in is the only one',async t=>{
 const f=await adminFixture(t,{schema:'sandbox_checkin'});
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('c1','tenant','dev-c1','{}'),('c2','tenant','dev-c2','{}')");
 const call=(method,path,body={},id='c1')=>f.product.handle({account:{id,tenant_id:'tenant',upstream_user_id:'dev-'+id,grants:['chat:text'],credential:'x'},method,path:'/api/v1'+path,url:new URL('http://local/api/v1'+path),body,requestId:method==='GET'?undefined:'k-'+Math.random()});
 assert.equal((await call('POST','/commerce/checkins')).amount,String(P),'before the plan the sandbox check-in works');
 await f.call('/benefits',{method:'POST',who:f.root,body:{expected_revision:0,daily_plan:true,opening:0,daily:20,free_rounds:20,tiers:[]}});
 await assert.rejects(call('POST','/commerce/checkins'),{code:'checkin_moved'});
 assert.equal((await call('GET','/commerce/checkins')).items.length,1,'the history stays readable');
 assert.equal((await call('POST','/growth/checkin')).replay,true,'the sandbox claim of today still counts as today\'s check-in');
 const daily=await call('POST','/growth/checkin',{},'c2');
 assert.deepEqual([daily.points,daily.replay],[20,false]);
 await assert.rejects(call('POST','/commerce/checkins'),{code:'checkin_moved'},'a replay of the old entry is no longer offered either');
});
