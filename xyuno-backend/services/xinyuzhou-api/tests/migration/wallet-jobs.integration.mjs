import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { Database } from '../../src/runtime/legacy-database.js';
import { JobsFacade as JobsService } from '../../src/runtime/jobs.js';
import { ControlService } from '../../src/runtime/admin-control.js';
import { BillingService } from '../../src/runtime/billing.js';
// Batch 2 (D1): the order of a turn is reserved before its task is queued and decided when the task ends.
const P=1_000_000,delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const quote={model:'paid-model',revision:1,purpose_revision:1,max_charge:2*P,rule_version:2};
test('turn orders follow their tasks: settle on success, release on failure, cancel and refusal',{timeout:60000},async t=>{
 const postgres=temporaryPostgres(),db=new Database(postgres.config,'wallet_jobs');
 let worker;
 t.after(async()=>{await worker?.close();await db.close();postgres.close();});
 await db.migrate();await new ControlService(db).migrate();
 const billing=new BillingService(db,{schema:'wallet_jobs_billing'});await billing.migrate();
 const account=(await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,profile_settings)
  VALUES('alice','fixture','alice','{"injection_enabled":false,"extraction_enabled":false}') RETURNING *`)).rows[0];
 Object.assign(account,{credential:'sk-test-alice',grants:['chat:text','history:read','history:write']});
 const owner={tenant_id:'fixture',upstream_user_id:'alice'};
 let fail=false;const calls=[];
 const inference={budget:async()=>({budget:12000,promptBudget:10000,inputBudget:2900,applicationCharacters:0}),
  generate:async(_,request,options)=>{calls.push(options.requestId);if(fail)throw new Error('upstream down');return {text:'好的。',usage:{prompt_tokens:8,completion_tokens:2}};},cancel:async()=>{}};
 worker=new JobsService({db,identity:{authenticate:async()=>account},credential:{seal:x=>x,open:x=>x},inference,pollMs:5,turnBilling:billing.wallets.turns});
 const snapshot={kind:'character',name:'角色',content:{identity:'角色'}};
 await db.query(`INSERT INTO conversations(id,account_id,title,kind,work_snapshot,model) VALUES('conv','alice','fixture','character',$1,'paid-model')`,[JSON.stringify(snapshot)]);
 const wallet=async()=>(await db.query('SELECT balance::int b,held::int h FROM wallet_jobs_billing.wallets WHERE user_id=$1',['alice'])).rows[0];
 const orders=async()=>(await db.query('SELECT request_id,state,reason FROM wallet_jobs_billing.chat_turns ORDER BY created_at')).rows;
 // The order is decided right after the task's final state is stored, so a read in between can still see the hold.
 const decided=async()=>{for(let i=0;i<200;i++){if(!(await orders()).some(o=>o.state==='reserved'))return;await delay(10);}assert.fail('order stayed reserved');};
 const run=async initial=>{
  worker.stopped=false;await worker.scan();
  for(let i=0;i<400;i++){
   const current=await worker.get(account,initial.id);
   if(['completed','failed','cancelled'].includes(current.status)){worker.stopped=true;return current;}
   await delay(10);
  }
  assert.fail('job did not finish');
 };
 await t.test('not published: the quote field is accepted and nothing is ordered',async()=>{
  worker.stopped=true;
  const done=await run(await worker.enqueue(account,'conv','turn',{expected_revision:0,input:{text:'你好'},chat_quote:quote},randomUUID()));
  assert.equal(done.status,'completed');assert.deepEqual(await orders(),[]);
 });
 await billing.wallets.publishPurposePrices('boss',{expected_revision:0,rules:['turn','candidate'].map(purpose=>({purpose,model:'paid-model',price:2*P,free_price:0,allow_free:false}))});
 await billing.credit(owner,{operationId:'fund',amount:10*P,reason:'sandbox'});
 let revision=1;
 await t.test('published: the order is reserved, then settled when the task completes; a replay does not charge twice',async()=>{
  const key=randomUUID(),body={expected_revision:revision,input:{text:'再聊一句'},chat_quote:quote};
  worker.stopped=true;
  const queued=await worker.enqueue(account,'conv','turn',body,key);
  assert.deepEqual(await wallet(),{b:10*P,h:2*P},'held while queued');
  assert.deepEqual((await orders()).map(o=>[o.request_id,o.state]),[[key,'reserved']]);
  const replayed=await worker.enqueue(account,'conv','turn',body,key);
  assert.equal(replayed.id,queued.id);assert.deepEqual(await wallet(),{b:10*P,h:2*P},'the same key holds nothing more');
  const done=await run(queued);assert.equal(done.status,'completed');revision=done.result.revision;
  await decided();
  assert.deepEqual(await wallet(),{b:8*P,h:0});
  assert.equal((await orders())[0].state,'charged');
  const generated=calls.length;
  await worker.enqueue(account,'conv','turn',body,key);
  assert.deepEqual(await wallet(),{b:8*P,h:0},'a replay after settlement charges nothing');
  assert.equal(calls.length,generated,'and does not generate again');
 });
 await t.test('a failed task releases the hold and charges nothing',async()=>{
  fail=true;
  const done=await run(await worker.enqueue(account,'conv','turn',{expected_revision:revision,input:{text:'会失败'},chat_quote:quote},randomUUID()));
  fail=false;assert.equal(done.status,'failed');
  await decided();
  assert.deepEqual(await wallet(),{b:8*P,h:0});
  assert.equal((await orders()).at(-1).state,'released');assert.equal((await orders()).at(-1).reason,'failed');
 });
 await t.test('a task cancelled before it ran releases the hold',async()=>{
  worker.stopped=true;
  const key=randomUUID(),queued=await worker.enqueue(account,'conv','turn',{expected_revision:revision,input:{text:'取消'},chat_quote:quote},key);
  assert.equal((await wallet()).h,2*P);
  const cancelled=await worker.cancel(account,queued.id,randomUUID());
  assert.equal(cancelled.status,'cancelled');
  assert.deepEqual(await wallet(),{b:8*P,h:0});assert.equal((await orders()).at(-1).state,'released');
 });
 await t.test('a refusal after the order releases it; a refusal before it creates nothing',async()=>{
  worker.stopped=true;
  const before=(await orders()).length;
  await assert.rejects(worker.enqueue(account,'conv','turn',{expected_revision:revision+7,input:{text:'版本过期'},chat_quote:quote},randomUUID()),{code:'revision_conflict'});
  assert.deepEqual(await wallet(),{b:8*P,h:0});assert.equal((await orders()).at(-1).state,'released');assert.equal((await orders()).at(-1).reason,'not_queued');
  await assert.rejects(worker.enqueue(account,'conv','turn',{expected_revision:revision,input:{text:'没报价'}},randomUUID()),{code:'chat_price_changed'});
  await assert.rejects(worker.enqueue(account,'conv','turn',{expected_revision:revision,input:{text:'价格变了'},chat_quote:{...quote,purpose_revision:5}},randomUUID()),{code:'chat_price_changed'});
  assert.equal((await orders()).length,before+1,'only the first refusal got as far as an order');
  assert.equal((await db.query("SELECT count(*)::int n FROM generation_jobs WHERE status='pending'")).rows[0].n,0);
 });
 await t.test('not enough credit refuses before any task is queued',async()=>{
  worker.stopped=true;
  await billing.debit(owner,{operationId:'drain',amount:7*P,reason:'sandbox'});
  const jobs=(await db.query('SELECT count(*)::int n FROM generation_jobs')).rows[0].n;
  const key=randomUUID();
  await assert.rejects(worker.enqueue(account,'conv','turn',{expected_revision:revision,input:{text:'没钱'},chat_quote:quote},key),{code:'insufficient_balance',status:402});
  assert.equal((await db.query('SELECT count(*)::int n FROM generation_jobs')).rows[0].n,jobs);
  await assert.rejects(worker.enqueue(account,'conv','turn',{expected_revision:revision,input:{text:'没钱'},chat_quote:quote},key),{code:'insufficient_balance'});
  assert.equal((await orders()).at(-1).state,'rejected');
 });
 await t.test('an order whose settlement was lost is decided by the sweep from the task state',async()=>{
  await billing.credit(owner,{operationId:'refill',amount:10*P,reason:'sandbox'});
  worker.stopped=true;
  const key=randomUUID(),queued=await worker.enqueue(account,'conv','turn',{expected_revision:revision,input:{text:'丢了回执'},chat_quote:quote},key);
  const saved=worker.turnBilling;worker.turnBilling={...saved,finish:async()=>{throw new Error('lost');}};
  const done=await run(queued);worker.turnBilling=saved;revision=done.result.revision;
  assert.equal(done.status,'completed');assert.equal((await orders()).at(-1).state,'reserved','the hook failed, the hold stays');
  await db.query("ALTER TABLE wallet_jobs_billing.chat_turns DISABLE TRIGGER chat_turns_immutable");
  await db.query("UPDATE wallet_jobs_billing.chat_turns SET deadline=now()-interval '1 second' WHERE request_id=$1",[key]);
  await db.query("ALTER TABLE wallet_jobs_billing.chat_turns ENABLE TRIGGER chat_turns_immutable");
  const before=(await wallet()).b;
  assert.deepEqual(await billing.wallets.sweep(),{settled:1,released:0,deferred:0});
  assert.equal((await orders()).at(-1).state,'charged');assert.equal((await wallet()).b,before-2*P);
  assert.deepEqual(await billing.wallets.sweep(),{settled:0,released:0,deferred:0});
 });
});
