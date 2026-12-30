import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// Batch 4 (G3): a notice with a reward becomes a work order; approving it sends the notice, rejecting it sends nothing.
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('a reward notice reaches the notice-grant work order and is sent only when the order is approved',async t=>{
 const f=await endpointFixture(t,'notice-grant',{caseArchive:true,separateAdminDatabase:true});
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
 const flow=await admin('POST','workflows',{tenant_id:'tenant-a',domain:'notice_grant',source:'notice_grant',
  config:{name:'通知发奖',reviewers:['operator-root'],actions:['send_notice'],reasons:[],checks:[]}});
 assert.equal(flow.domain,'notice_grant');
 await admin('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
 const alice=await f.account('alice'),bob=await f.account('bob');
 const total=Number((await f.db.query("SELECT count(*) n FROM accounts WHERE tenant_id='tenant-a' AND product_status='active'")).rows[0].n);
 const notices=async account=>(await f.db.query("SELECT payload FROM product_events WHERE account_id=$1 AND kind='system_notice'",[account])).rows;
 const submit=(title,body={})=>admin('POST','notices',{tenant_id:'tenant-a',title,text:'正文',all:true,ids:[],expected:total,reward:'general',points:5,...body},{key:randomUUID()});
 const find=async batch=>{
  for(let i=0;i<40;i++){
   const row=(await admin('GET','work-orders?domain=notice_grant')).items.find(item=>item.case_id===batch);
   if(row)return row;
   await delay(250);
  }
 };
 const first=await submit('发奖一');
 assert.equal(first.status,'pending');
 const row=await find(first.id);
 assert.ok(row,'the batch reached the work-order queue');
 const detail=await admin('GET','work-orders/'+row.id);
 await t.test('the order shows the batch and nothing was sent',async()=>{
  assert.deepEqual([detail.domain,detail.source,detail.state,detail.assignee],['notice_grant','notice_grant','assigned','operator-root']);
  assert.equal(detail.display_title,'发奖一');
  assert.deepEqual([detail.evidence.title,detail.evidence.reward,detail.evidence.evidence.points,detail.evidence.evidence.expected],['发奖一','general',5,total]);
  assert.deepEqual(detail.config.actions,['send_notice']);
  assert.equal((await notices(alice.account_id)).length+(await notices(bob.account_id)).length,0);
 });
 await t.test('a decision that names another action, or rejects without a reason, is refused',async()=>{
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'approved',action:'reject'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'rejected'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'verified_paid',reason:'x'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision+5,conclusion:'approved'},{status:409,code:'revision_conflict'});
  assert.equal((await notices(alice.account_id)).length,0);
 });
 const key=randomUUID(),body={revision:detail.revision,conclusion:'approved',reason:'金额合理'};
 await t.test('approving sends the notice to every active account once',async()=>{
  const decided=await admin('POST','work-orders/'+detail.id+'/decide',body,{key});
  assert.equal(decided.state,'completed',decided.error);
  assert.deepEqual([decided.conclusion,decided.action],['approved','send_notice']);
  assert.equal((await notices(alice.account_id)).length,1);
  assert.equal((await notices(alice.account_id))[0].payload.label,'永久通用电量 × 5');
  assert.equal(Number((await f.db.query("SELECT count(*) n FROM product_events WHERE kind='system_notice'")).rows[0].n),total);
  assert.deepEqual((await f.db.query('SELECT status,reviewed_by,sent_count FROM notice_batches WHERE id=$1',[first.id])).rows[0],{status:'approved',reviewed_by:'operator-root',sent_count:total});
 });
 await t.test('the same decision again replays; a different one is refused; nothing is sent twice',async()=>{
  assert.equal((await admin('POST','work-orders/'+detail.id+'/decide',body,{key})).state,'completed');
  await admin('POST','work-orders/'+detail.id+'/decide',{...body,conclusion:'rejected',reason:'反悔'},{status:409});
  assert.equal(Number((await f.db.query("SELECT count(*) n FROM product_events WHERE kind='system_notice'")).rows[0].n),total);
 });
 await t.test('a rejected batch is dropped without a word to anyone',async()=>{
  const second=await submit('发奖二',{reward:'timed_general',points:3});
  const order=await find(second.id),view=await admin('GET','work-orders/'+order.id);
  const decided=await admin('POST','work-orders/'+view.id+'/decide',{revision:view.revision,conclusion:'rejected',reason:'不批准'},{key:randomUUID()});
  assert.equal(decided.state,'completed',decided.error);
  assert.deepEqual([decided.conclusion,decided.action],['rejected','reject']);
  assert.equal((await f.db.query('SELECT status FROM notice_batches WHERE id=$1',[second.id])).rows[0].status,'rejected');
  assert.equal(Number((await f.db.query("SELECT count(*) n FROM product_events WHERE resource_id=$1",[second.id])).rows[0].n),0);
 });
 await t.test('a notice without a reward is sent at once and never becomes an order',async()=>{
  const plain=await submit('通知三',{reward:'none',points:undefined});
  assert.equal(plain.status,'sent');
  await delay(1500);
  assert.equal((await admin('GET','work-orders?domain=notice_grant')).items.some(item=>item.case_id===plain.id),false);
 });
});
