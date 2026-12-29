import test from 'node:test';
import assert from 'node:assert/strict';
import {paymentStack,P} from '../helpers/payment-stack.mjs';
// Batch 3 (E5, E4): offers and quotes, membership delivery with its opening gift, and the facts and conclusions of the review domain.
const code=async promise=>{try{await promise;}catch(error){return error.code;}return undefined;};
test('quotes, revisions and protection decide which orders can be created',async t=>{
 const s=await paymentStack(t,{schema:'pay_offers',newOrders:['wechat']});
 await s.offer('pack6');await s.offer('plain',{first_bonus_points:0,regular_bonus_points:0,base_points:10,amount_minor:1000});
 const a=await s.account('a1'),b=await s.account('b1','other');
 const create=(account,body,membership=false)=>s.unit.transaction(sc=>s.service.createOrder(sc,account,body,membership));
 const body=(sku,revision,channel='wechat',client='qr')=>({sku,expected_revision:revision,payment:{channel,client}});
 await t.test('a closed channel, a wrong client and unknown fields are refused with the same hint',async()=>{
  assert.equal(await code(create(a,body('pack6',1,'alipay'))),'offer_changed');
  assert.equal(await code(create(a,body('pack6',1,'wechat','h5'))),'offer_changed');
  assert.equal(await code(create(a,{...body('pack6',1),extra:1})),'unknown_field');
  assert.equal(await code(create(a,body('pack6',1,'apple'))),'invalid_field');
  assert.equal(await code(create(a,body('nope',1))),'quote_changed');
  assert.equal(await code(create(a,body('pack6',2))),'quote_changed');
  assert.equal(await code(create(a,body('pack6',1),true)),'quote_changed','a pack is not a membership');
 });
 await t.test('several ordinary unpaid orders may stand at once, a new revision does not touch the old',async()=>{
  const first=await create(a,body('plain',1)),second=await create(a,body('plain',1));
  assert.notEqual(first.order_id,second.order_id);
  await s.unit.transaction(sc=>sc.payments.saveOffer({tenant_id:'*',sku:'plain',revision:2,kind:'credits',name:'plain',amount_minor:1200,base_points:10,first_bonus_points:0,regular_bonus_points:0,days:null,channels:['wechat'],enabled:true,updated_by:'boss'}));
  assert.equal(await code(create(a,body('plain',1))),'quote_changed');
  const third=await create(a,body('plain',2));
  assert.equal(third.amount_minor,1200);
  const old=await s.unit.transaction(sc=>s.service.read(sc,a.id,first.order_id));
  assert.deepEqual([old.amount_minor,old.pack_revision],[1000,1],'an order keeps the price it was created at');
 });
 await t.test('an order that may have been paid protects its product; a never-issued one never does',async()=>{
  const c=await s.account('c1'),pending=await create(c,body('pack6',1));
  await s.service.checkout(c,pending.order_id);
  await s.age(pending.order_id,-1);
  assert.equal(await code(create(c,body('pack6',1))),'offer_changed','expired but possibly paid: protected');
  assert.equal(await code(create(c,body('plain',2))),undefined,'another product is not');
 });
 await t.test('a tenant offer replaces the global one for that tenant only; a disabled one hides it',async()=>{
  await s.unit.transaction(sc=>sc.payments.saveOffer({tenant_id:'other',sku:'pack6',revision:1,kind:'credits',name:'tenant pack',amount_minor:300,base_points:3,first_bonus_points:0,regular_bonus_points:0,days:null,channels:['wechat'],enabled:true,updated_by:'boss'}));
  const catalog=await s.unit.transaction(sc=>s.service.catalog(sc,b,false));
  assert.equal(catalog.items.find(i=>i.sku==='pack6').amount_minor,300);
  const own=await s.unit.transaction(sc=>s.service.catalog(sc,a,false));
  assert.equal([...own.items,own.first_recharge.offer].find(i=>i?.sku==='pack6').amount_minor,600);
  await s.unit.transaction(sc=>sc.payments.saveOffer({tenant_id:'other',sku:'pack6',revision:2,kind:'credits',name:'tenant pack',amount_minor:300,base_points:3,first_bonus_points:0,regular_bonus_points:0,days:null,channels:['wechat'],enabled:false,updated_by:'boss'}));
  assert.equal(await code(create(b,body('pack6',2))),'quote_changed');
 });
 await t.test('the catalog lists only open channels and flags a pack the account already holds an order for',async()=>{
  const d=await s.account('d1');
  const before=await s.unit.transaction(sc=>s.service.catalog(sc,d,false));
  const offer=before.first_recharge.offer;
  assert.deepEqual([offer.sku,offer.revision,offer.points,offer.bonus_points,offer.first_recharge,offer.channels],['pack6',1,8,2,true,['wechat']]);
  assert.equal(before.first_recharge_used,false);
  const order=await create(d,body('pack6',1));
  await s.service.checkout(d,order.order_id);
  s.wx.pay(order.order_id.slice(6));
  await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(order.order_id.slice(6))));
  const after=await s.unit.transaction(sc=>s.service.catalog(sc,d,false));
  assert.deepEqual([after.first_recharge_used,after.first_recharge.offer],[true,undefined]);
  const repeat=after.items.find(i=>i.sku==='pack6');
  assert.deepEqual([repeat.revision,repeat.bonus_points,repeat.first_recharge],[1+2**52,1,false]);
 });
 await t.test('an account that is not active cannot create an order',async()=>{
  const e=await s.account('e1');
  await s.db.query("UPDATE accounts SET product_status='suspended' WHERE id='e1'");
  assert.equal(await code(create(e,body('plain',2))),'account_unavailable');
 });
});
test('a membership is delivered with its opening gift once, and a renewal continues the same term',async t=>{
 const s=await paymentStack(t,{schema:'pay_member'});
 await s.billing.wallets.publishBenefits('boss',{expected_revision:0,daily_plan:false,opening:0,daily:20,free_rounds:20,tiers:[{id:'vip',name:'月卡',opening:5,daily:10,unlimited:true}]});
 await s.offer('vip',{kind:'membership',base_points:0,first_bonus_points:0,regular_bonus_points:0,days:30,amount_minor:3000});
 const a=await s.account('a1');
 const buy=async()=>{
  const order=await s.create(a,'vip','alipay',{membership:true});
  await s.service.checkout(a,order.order_id);
  const number=order.order_id.slice(6);
  s.ali.trades.set(number,{state:'WAIT_BUYER_PAY',total:3000});s.ali.pay(number);
  assert.equal(await s.notify(s.ali,'alipay',s.ali.notification(number)),'accepted');
  return order;
 };
 const first=await buy();
 assert.deepEqual([first.kind,first.membership_duration_days,first.membership_rewards.opening_points],['membership',30,5]);
 const read=id=>s.unit.transaction(sc=>s.service.read(sc,a.id,id));
 const paid=await read(first.order_id);
 assert.equal(paid.status,'paid');
 const entitlement=(await s.db.query("SELECT product_id,starts_at,expires_at,order_id FROM product_entitlements WHERE account_id='a1' ORDER BY starts_at")).rows;
 assert.equal(entitlement.length,1);assert.equal(entitlement[0].product_id,'vip');
 assert.equal(Math.round((entitlement[0].expires_at-entitlement[0].starts_at)/86400000),30);
 assert.equal(await s.balance(a),5*P,'the opening gift, once');
 assert.equal((await s.db.query(`SELECT count(*)::int n FROM ${s.billing.schema}.entries WHERE operation_id='adjust:reward:membership-opening:${first.order_id}'`)).rows[0].n,1);
 await s.service.deliver(first.order_id);
 assert.equal(await s.balance(a),5*P);
 const second=await buy();
 const terms=(await s.db.query("SELECT starts_at,expires_at FROM product_entitlements WHERE account_id='a1' ORDER BY starts_at")).rows;
 assert.equal(terms.length,2);
 assert.equal(+terms[1].starts_at,+terms[0].expires_at,'the renewal starts where the first term ends');
 assert.equal(await s.balance(a),10*P);
 const catalog=await s.unit.transaction(sc=>s.service.catalog(sc,a,true));
 assert.deepEqual(catalog.items.map(i=>[i.sku,i.kind,i.days,i.channels]),[['vip','membership',30,['wechat','alipay']]]);
 assert.notEqual(second.order_id,first.order_id);
});
test('review facts are whitelisted, conclusions are recorded once, and nothing else moves',async t=>{
 const s=await paymentStack(t,{schema:'pay_review'});
 await s.offer('pack6');
 const a=await s.account('a1');
 const id=(await s.create(a,'pack6')).order_id,number=id.slice(6);
 await s.service.checkout(a,id);const tx=s.wx.pay(number);
 await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number,{total:1,payer_total:1})));
 const [review]=await s.reviews("order_id='"+id+"'");
 const snapshot=async()=>JSON.stringify([(await s.attempt(id)),(await s.order(id)),await s.receipts(),await s.balance(a)]);
 const before=await snapshot();
 await t.test('the stored fact has only whitelisted evidence and cannot be rewritten',async()=>{
  assert.deepEqual(Object.keys(review.evidence).sort().filter(k=>!['observed_at'].includes(k)),
   ['attempt_state','channel','delivered','expected_total','merchant','observed_total','order_status','out_trade_no','payer_total','reason','trade_state','transaction_id'].sort());
  assert.equal(review.evidence.transaction_id,tx);
  await assert.rejects(s.db.query("UPDATE payment_reviews SET evidence='{}'::jsonb WHERE order_id=$1",[id]),{code:'23000'});
 });
 const reviewId=(await s.db.query('SELECT id FROM payment_reviews WHERE order_id=$1',[id])).rows[0].id;
 await t.test('a conclusion is recorded with the person and the reason, and replays',async()=>{
  const conclude=body=>s.unit.transaction(sc=>s.service.conclude(sc,'op1',reviewId,body));
  assert.equal(await code(conclude({conclusion:'verified_paid',reason:'  ',work_order_revision:2})),'invalid_field');
  assert.equal(await code(conclude({conclusion:'refund',reason:'x',work_order_revision:2})),'invalid_field');
  assert.equal(await code(conclude({conclusion:'no_action',reason:'x'})),'revision_required');
  assert.equal(await code(conclude({conclusion:'no_action',reason:'x',work_order_revision:2,extra:1})),'unknown_field');
  const done=await conclude({conclusion:'verified_unpaid',reason:'  channel shows unpaid  ',work_order_revision:2});
  assert.deepEqual([done.status,done.conclusion,done.reason,done.reviewed_by,done.replay],['concluded','verified_unpaid','channel shows unpaid','op1',false]);
  const again=await conclude({conclusion:'verified_unpaid',reason:'channel shows unpaid',work_order_revision:3});
  assert.equal(again.replay,true);
  assert.equal(await code(conclude({conclusion:'refund_handled',reason:'channel shows unpaid',work_order_revision:3})),'idempotency_conflict');
  assert.equal(await code(s.unit.transaction(sc=>s.service.conclude(sc,'op2',reviewId,{conclusion:'verified_unpaid',reason:'channel shows unpaid',work_order_revision:3}))),'idempotency_conflict','another person cannot re-sign it');
  assert.equal(await code(s.unit.transaction(sc=>s.service.conclude(sc,'op1','prv_missing',{conclusion:'no_action',reason:'x',work_order_revision:2}))),'not_found');
 });
 await t.test('the order, its attempt, the receipts and the wallet are exactly as they were',async()=>{
  assert.equal(await snapshot(),before);
  assert.equal((await s.attempt(id)).review,'identity_or_amount','the order stays stopped');
  assert.equal(await s.unit.transaction(sc=>sc.payments.unsettled(a.id)),false,'a concluded review no longer pauses deactivation');
 });
 await t.test('an Apple Sandbox order outside the review list enters the same domain through the intake',async()=>{
  const intake=input=>s.unit.transaction(sc=>s.service.openReview(sc,input));
  const apple=await intake({accountId:a.id,orderId:'apple_order_1',kind:'apple_sandbox_unlisted',channel:'apple',
   evidence:{reason:'sandbox_not_listed',environment:'Sandbox',transaction_id:'2000000123',signature:'must not be stored',payer:'x'}});
  const [row]=await s.reviews("order_id='apple_order_1'");
  assert.deepEqual([row.kind,row.status,row.evidence.environment,row.evidence.transaction_id],['apple_sandbox_unlisted','pending','Sandbox','2000000123']);
  assert.equal('signature' in row.evidence||'payer' in row.evidence,false,'only whitelisted facts are kept');
  assert.equal(await code(intake({accountId:a.id,orderId:'apple_order_2',kind:'apple_sandbox_unlisted',channel:'apple',evidence:{environment:'Sandbox'}})),'invalid_review');
  assert.ok(apple.startsWith('prv_'));
 });
});
