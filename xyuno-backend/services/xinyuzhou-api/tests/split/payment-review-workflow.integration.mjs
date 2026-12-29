import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// Batch 3 (E4): a held payment becomes a work order with read-only evidence; the person's conclusion is recorded on the Client and moves nothing.
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('a held payment reaches the payment-review work order, and its conclusion is recorded once without touching the order',async t=>{
 const f=await endpointFixture(t,'payment-review',{caseArchive:true,separateAdminDatabase:true});
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
 const flow=await admin('POST','workflows',{tenant_id:'tenant-a',domain:'payment_review',source:'payment_review',
  config:{name:'支付核对',reviewers:['operator-root'],actions:['record_conclusion'],reasons:[],checks:[]}});
 assert.equal(flow.domain,'payment_review');
 await admin('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
 const alice=await f.account('alice'),accountId=alice.account_id;
 const order={id:'order_'+'a'.repeat(32)};
 await f.db.query(`INSERT INTO product_orders(id,account_id,product_id,snapshot,payment_mode) VALUES($1,$2,'pack6','{}','wechat')`,[order.id,accountId]);
 const evidence={reason:'identity_or_amount',channel:'wechat',merchant:'1900000001',out_trade_no:'a'.repeat(32),expected_total:600,observed_total:1,transaction_id:'4200000000000000001',delivered:false,order_status:'pending'};
 const reviewId='prv_'+randomUUID().replaceAll('-','');
 await f.db.query(`INSERT INTO payment_reviews(id,account_id,order_id,kind,channel,evidence) VALUES($1,$2,$3,'discrepancy','wechat',$4)`,[reviewId,accountId,order.id,evidence]);
 const snapshot=async()=>JSON.stringify((await f.db.query("SELECT status,paid_at FROM product_orders WHERE id=$1",[order.id])).rows);
 const before=await snapshot();
 let row;
 for(let i=0;i<40&&!row;i++){
  const list=await admin('GET','work-orders?domain=payment_review');
  row=list.items.find(item=>item.case_id===reviewId);
  if(!row)await delay(250);
 }
 assert.ok(row,'the held payment reached the work-order queue');
 const detail=await admin('GET','work-orders/'+row.id);
 await t.test('the order carries the evidence read-only, without the payer or the signature',()=>{
  assert.deepEqual([detail.domain,detail.source,detail.state,detail.assignee],['payment_review','payment_review','assigned','operator-root']);
  assert.equal(detail.evidence.kind,'discrepancy');
  assert.equal(detail.evidence.evidence.transaction_id,'4200000000000000001');
  assert.equal(detail.evidence.evidence.expected_total,600);
  assert.equal('payer' in detail.evidence.evidence,false);
  assert.equal(detail.display_title,'a'.repeat(32));
  assert.deepEqual(detail.config.actions,['record_conclusion']);
 });
 await t.test('a conclusion that names an action it may not take, or leaves no reason, is refused',async()=>{
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'approved',reason:'x'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'verified_paid'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'verified_paid',reason:'x',action:'refund'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision+5,conclusion:'verified_paid',reason:'x'},{status:409,code:'revision_conflict'});
 });
 const key=randomUUID(),body={revision:detail.revision,conclusion:'refund_handled',reason:'已在商户后台核实并退款'};
 await t.test('the conclusion is recorded on the Client and the order, receipts and wallet are untouched',async()=>{
  const decided=await admin('POST','work-orders/'+detail.id+'/decide',body,{key});
  assert.equal(decided.state,'completed',decided.error);
  assert.deepEqual([decided.conclusion,decided.action],['refund_handled','record_conclusion']);
  const review=(await f.db.query('SELECT status,conclusion,reason,reviewed_by FROM payment_reviews WHERE id=$1',[reviewId])).rows[0];
  assert.deepEqual([review.status,review.conclusion,review.reason,review.reviewed_by],['concluded','refund_handled','已在商户后台核实并退款','operator-root']);
  assert.equal(await snapshot(),before,'the order is as it was');
  assert.equal((await f.db.query("SELECT count(*)::int n FROM payment_receipts")).rows[0].n,0);
 });
 await t.test('the same decision again replays; a different one is refused',async()=>{
  assert.equal((await admin('POST','work-orders/'+detail.id+'/decide',body,{key})).state,'completed');
  await admin('POST','work-orders/'+detail.id+'/decide',{...body,conclusion:'no_action'},{status:409});
  assert.equal((await f.db.query("SELECT conclusion FROM payment_reviews WHERE id=$1",[reviewId])).rows[0].conclusion,'refund_handled');
 });
});
