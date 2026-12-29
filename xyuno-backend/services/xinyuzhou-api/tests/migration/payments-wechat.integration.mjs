import test from 'node:test';
import assert from 'node:assert/strict';
import {paymentStack,P} from '../helpers/payment-stack.mjs';
// Batch 3 (E1): the WeChat Native flow on a real database against an offline platform.
const qr=order=>order.kind==='qr'?order:undefined;
async function ready(t,schema,sku='pack6'){
 const s=await paymentStack(t,{schema});
 await s.offer(sku);
 return s;
}
test('a first order is paid by one signed notification, and every replay changes nothing',async t=>{
 const s=await ready(t,'pay_wx_flow'),a=await s.account('a1');
 const order=await s.create(a,'pack6');
 assert.deepEqual([order.status,order.channel,order.payment_client,order.points,order.bonus_points,order.first_recharge,order.pack_revision,order.amount_minor],['awaiting_payment','wechat','qr',8,2,true,1,600]);
 assert.equal(order.payment_review_pending,false);
 const id=order.order_id,number=id.slice('order_'.length);
 assert.equal((await s.attempt(id)).state,'ready');
 assert.equal(s.wx.calls.length,0,'creating an order sends nothing');
 await t.test('checkout marks the order issued before the request and returns the one verified code',async()=>{
  const code=await s.service.checkout(a,id);
  assert.deepEqual([code.kind,code.channel,code.payment_client,code.order_id],['qr','wechat','qr',id]);
  assert.match(code.url,/^weixin:\/\//);
  const attempt=await s.attempt(id);
  assert.deepEqual([attempt.state,attempt.token,attempt.failures],['open',null,0]);
  assert.ok(attempt.issued_at);
  assert.equal(s.wx.calls.filter(c=>c.method==='POST').length,1);
  const again=await s.service.checkout(a,id);
  assert.equal(again.url,code.url,'the same code is shown inside its validity');
  assert.equal(s.wx.calls.length,1,'and the channel is not asked again');
  assert.equal(s.wx.badRequests,0);
 });
 await t.test('a signed success notice records the receipt, delivers once, and pays the order',async()=>{
  const transaction=s.wx.pay(number);
  const outcome=await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number)));
  assert.equal(outcome,'accepted');
  assert.deepEqual(await s.order(id).then(o=>o.status),'paid');
  const attempt=await s.attempt(id);
  assert.deepEqual([attempt.state,attempt.token,attempt.due_at],['delivered',null,null]);
  const [receipt]=await s.receipts();
  assert.deepEqual([receipt.order_id,receipt.transaction_id,receipt.payer_total],[id,transaction,600]);
  assert.ok(receipt.delivered_at);
  assert.equal(await s.balance(a),8*P,'six points and the first gift of two');
  assert.deepEqual(await s.credits(id),{n:1,amount:String(8*P)});
  const entry=(await s.db.query(`SELECT reason,metadata FROM ${s.billing.schema}.entries WHERE operation_id=$1`,['adjust:order:'+id])).rows[0];
  assert.equal(entry.reason,'wechat_topup');assert.equal(entry.metadata.first_recharge,true);assert.equal(entry.metadata.bonus,2*P);
 });
 await t.test('replaying the same notice, or a sync, is accepted and moves nothing',async()=>{
  const notice=s.wx.notification(s.wx.successNotice(number),{id:'NTF-REPLAY'});
  assert.equal(await s.notify(s.wx,'wechat',notice),'accepted');
  assert.equal(await s.notify(s.wx,'wechat',notice),'accepted');
  assert.equal((await s.service.sync(a,id)).status,'paid');
  assert.equal(await s.balance(a),8*P);
  assert.equal((await s.receipts()).length,1);
  assert.equal((await s.credits(id)).n,1);
  assert.deepEqual((await s.reviews()).length,0);
  const read=await s.unit.transaction(sc=>s.service.read(sc,a.id,id));
  assert.deepEqual([read.status,read.payer_total_minor,read.credited_points],['paid',600,'8']);
 });
 await t.test('the second purchase is a repeat: the quote moves above 2^52 and the gift is the regular one',async()=>{
  await assert.rejects(s.create(a,'pack6','wechat',{revision:1}),{code:'quote_changed'});
  const second=await s.create(a,'pack6');
  assert.equal(second.first_recharge,false);assert.equal(second.bonus_points,1);
  await s.service.checkout(a,second.order_id);
  const n2=second.order_id.slice(6);s.wx.pay(n2);
  assert.equal(await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(n2))),'accepted');
  assert.equal(await s.balance(a),8*P+7*P);
 });
});
test('a notice that disagrees with the frozen order stops it for a person and credits nothing',async t=>{
 const s=await ready(t,'pay_wx_mismatch'),a=await s.account('a1');
 await t.test('a wrong amount',async()=>{
  const id=(await s.create(a,'pack6')).order_id,number=id.slice(6);
  await s.service.checkout(a,id);s.wx.pay(number);
  assert.equal(await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number,{total:1,payer_total:1}))),'conflict');
  const attempt=await s.attempt(id);
  assert.equal(attempt.review,'identity_or_amount');assert.equal(attempt.due_at,null);
  assert.equal((await s.receipts()).length,0);assert.equal(await s.balance(a),0);
  const [review]=await s.reviews("order_id='"+id+"'");
  assert.deepEqual([review.kind,review.status,review.evidence.reason,review.evidence.expected_total,review.evidence.observed_total],['discrepancy','pending','identity_or_amount',600,1]);
  assert.equal('payer' in review.evidence||'openid' in review.evidence,false);
  const view=await s.unit.transaction(sc=>s.service.read(sc,a.id,id));
  assert.deepEqual([view.status,view.payment_review_pending],['awaiting_payment',true]);
  assert.equal((await s.service.checkout(a,id)).payment_review_pending,true,'a held order is not issued again');
  assert.equal(s.wx.calls.filter(c=>c.method==='POST').length,1);
  assert.equal(await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number))),'conflict','later correct evidence does not release a held order');
  assert.equal(await s.balance(a),0);
  await assert.rejects(s.create(a,'pack6'),{code:'offer_changed'},'a held order protects its product from a second purchase');
 });
 await t.test('a signed notice from another merchant holds the order it names',async()=>{
  const b=await s.account('b1'),id=(await s.create(b,'pack6')).order_id,number=id.slice(6);
  await s.service.checkout(b,id);s.wx.pay(number);
  const {NotificationRejected}=await import('../../src/business/payments/channel.js');
  const channel=s.map.get('wechat'),notice=s.wx.notification(s.wx.successNotice(number,{mchid:'1900000099'}));
  let rejection;
  try{channel.verifyNotification({contentType:notice.contentType,headers:notice.headers,body:notice.raw});}catch(error){rejection=error;}
  assert.ok(rejection instanceof NotificationRejected);
  await s.service.noteMismatch('wechat',rejection);
  assert.equal((await s.attempt(id)).review,'notification_mismatch');
  assert.equal((await s.reviews("order_id='"+id+"'"))[0].kind,'discrepancy');
 });
 await t.test('a refund notice is a held signal, and the already delivered credit stays',async()=>{
  const c=await s.account('c1'),id=(await s.create(c,'pack6')).order_id,number=id.slice(6);
  await s.service.checkout(c,id);const tx=s.wx.pay(number);
  assert.equal(await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number))),'accepted');
  const before=await s.balance(c);
  const outcome=await s.notify(s.wx,'wechat',s.wx.notification(s.wx.refundNotice(number,tx,{total:600,refund:600}),{event:'REFUND.SUCCESS',type:'refund'}));
  assert.equal(outcome,'accepted','a matching refund notice is saved as a fact');
  assert.equal(await s.balance(c),before,'nothing is reversed');
  const [review]=await s.reviews("order_id='"+id+"'");
  assert.deepEqual([review.kind,review.evidence.reason,review.evidence.delivered,review.evidence.refund_total],['refund_signal','refund',true,600]);
  assert.equal((await s.credits(id)).n,1);
  const mismatched=await s.notify(s.wx,'wechat',s.wx.notification(s.wx.refundNotice(number,tx,{total:700,refund:100}),{event:'REFUND.SUCCESS',type:'refund'}));
  assert.equal(mismatched,'conflict');
 });
});
test('a lost answer, a cut stream and a dead process keep the original number and settle once',async t=>{
 const s=await ready(t,'pay_wx_unknown'),a=await s.account('a1');
 const id=(await s.create(a,'pack6')).order_id,number=id.slice(6);
 await t.test('a timeout on the first request leaves the order issued, with its number',async()=>{
  s.wx.faults.push('timeout');
  const slow=s.wx.channel({timeoutMs:40});s.map.set('wechat',slow);
  const result=await s.service.checkout(a,id);
  assert.equal(result.order_id,id);assert.equal(result.kind,undefined,'no code was shown');
  const attempt=await s.attempt(id);
  assert.deepEqual([attempt.state,attempt.failures,attempt.last_result,attempt.token],['issued',1,'response_unknown',null]);
  assert.equal(attempt.out_trade_no,number);
  assert.equal((await s.service.checkout(a,id)).kind,undefined,'the player cannot hurry a backed-off order');
  assert.equal(s.wx.calls.length,1);
 });
 await t.test('the recovery query uses the same number; before the deadline an unknown trade is only slow',async()=>{
  await s.due(id);
  await s.service.recover(id);
  assert.equal(s.wx.calls.at(-1).path.includes(number),true);
  const attempt=await s.attempt(id);
  assert.deepEqual([attempt.state,attempt.failures,attempt.last_result],['issued',0,'ORDER_NOT_EXIST']);
  assert.equal(s.wx.calls.filter(c=>c.method==='POST').length,1,'no second order was created');
 });
 await t.test('a cut answer is retried with backoff, never as a held order',async()=>{
  s.wx.trades.set(number,{state:'NOTPAY',total:600});
  await s.due(id);s.wx.faults.push('cut');
  await s.service.recover(id);
  let attempt=await s.attempt(id);
  assert.deepEqual([attempt.failures,attempt.review,attempt.last_result],[1,null,'response_unknown']);
  assert.ok(new Date(attempt.due_at)>new Date());
 });
 await t.test('the payment lands while nobody is looking; a fresh instance with a dead holder finds it and delivers once',async()=>{
  s.wx.pay(number);
  await s.db.query("UPDATE payment_attempts SET token=gen_random_uuid(),due_at=clock_timestamp()-interval '1 second' WHERE order_id=$1",[id]);
  const {PaymentService}=await import('../../src/business/payments/service.js');
  const successor=new PaymentService(s.unit,s.map,s.service.settings);
  assert.equal(await successor.sweep(),1);
  assert.equal((await s.order(id)).status,'paid');
  assert.equal((await s.credits(id)).n,1);
  assert.equal(await successor.sweep(),0);
 });
});
test('delivery is separate from receipt, and interrupted delivery is finished exactly once',async t=>{
 const s=await ready(t,'pay_wx_delivery'),a=await s.account('a1');
 const id=(await s.create(a,'pack6')).order_id,number=id.slice(6);
 await s.service.checkout(a,id);s.wx.pay(number);
 s.state.ledgerFails=true;
 assert.equal(await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number))),'accepted','the receipt commits even when delivery cannot');
 let attempt=await s.attempt(id);
 assert.equal(attempt.state,'received');assert.equal((await s.order(id)).status,'pending');
 assert.equal((await s.receipts())[0].delivered_at,null);assert.equal(await s.balance(a),0);
 s.state.ledgerFails=false;
 const results=await Promise.allSettled(Array.from({length:12},()=>s.service.deliver(id)));
 assert.equal(results.filter(r=>r.status==='fulfilled'&&r.value===true).length,1,'twelve concurrent deliveries, one wins');
 assert.deepEqual(await s.credits(id),{n:1,amount:String(8*P)});
 assert.equal((await s.order(id)).status,'paid');
 await Promise.all(Array.from({length:6},()=>s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number),{id:'NTF-X'}))));
 assert.equal((await s.credits(id)).n,1);
});
test('two original orders claiming one transaction number are both stopped and the credit is never doubled',async t=>{
 const s=await ready(t,'pay_wx_contest'),a=await s.account('a1'),b=await s.account('b1');
 const ia=(await s.create(a,'pack6')).order_id,ib=(await s.create(b,'pack6')).order_id;
 await s.service.checkout(a,ia);await s.service.checkout(b,ib);
 const tx=s.wx.pay(ia.slice(6)),other=s.wx.pay(ib.slice(6),{transaction_id:tx});
 assert.equal(other,tx);
 const [x,y]=await Promise.all([s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(ia.slice(6)))),s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(ib.slice(6))))]);
 assert.deepEqual([x,y].sort(),['accepted','conflict'],'one claim stands, the other is refused');
 assert.equal((await s.receipts()).length,1,'the database holds one receipt for the transaction');
 const credited=(await s.credits(ia)).n+(await s.credits(ib)).n;
 assert.ok(credited<=1,'at most one of the two was paid out');
 const reviews=await s.reviews();
 assert.deepEqual(reviews.map(r=>r.kind),['trade_contested','trade_contested']);
 assert.deepEqual(new Set(reviews.map(r=>r.order_id)),new Set([ia,ib]));
 assert.deepEqual(new Set(reviews.map(r=>r.peer_order_id)),new Set([ia,ib]));
 for(const id of [ia,ib])assert.ok((await s.attempt(id)).review,id+' is held');
 const owner=(await s.receipts())[0].order_id;
 assert.equal((await s.credits(owner===ia?ib:ia)).n,0,'the loser is never credited');
 assert.equal(await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(ib.slice(6)))),'conflict');
 assert.equal((await s.receipts()).length,1);
});
test('after the deadline an unpaid order is closed at the channel, a paid one is delivered, and an unsent one is cancelled',async t=>{
 const s=await ready(t,'pay_wx_expiry'),a=await s.account('a1');
 await t.test('never sent: cancelled locally, nothing leaves',async()=>{
  const id=(await s.create(a,'pack6')).order_id;
  await s.age(id,-5);await s.due(id);
  await s.service.recover(id);
  assert.deepEqual([(await s.attempt(id)).state,(await s.order(id)).status],['closed','cancelled']);
  assert.equal(s.wx.calls.length,0);
 });
 await t.test('sent and unpaid: queried, then closed on the channel, then cancelled',async()=>{
  const id=(await s.create(a,'pack6')).order_id;
  await s.service.checkout(a,id);
  await s.age(id,-5);await s.due(id);
  await s.service.recover(id);
  assert.equal(s.wx.trades.get(id.slice(6)).state,'CLOSED');
  assert.deepEqual([(await s.attempt(id)).state,(await s.order(id)).status],['closed','cancelled']);
  assert.equal((await s.reviews("order_id='"+id+"'")).length,0);
 });
 await t.test('paid in the last second: the close is refused as ORDERPAID and the payment is found',async()=>{
  const id=(await s.create(a,'pack6')).order_id,number=id.slice(6);
  await s.service.checkout(a,id);await s.age(id,-5);
  const original=s.wx.transport;let first=true;
  s.wx.transport=async(url,init)=>{if(init.method==='GET'&&first){first=false;const r=await original(url,init);s.wx.pay(number);return r;}return original(url,init);};
  s.map.set('wechat',s.wx.channel());
  await s.due(id);await s.service.recover(id);
  assert.notEqual((await s.order(id)).status,'cancelled','the order was not cancelled over a payment');
  await s.due(id);await s.service.recover(id);
  assert.equal((await s.order(id)).status,'paid');
  assert.equal((await s.credits(id)).n,1);
 });
 await t.test('too close to the deadline for the channel: no request is made',async()=>{
  const id=(await s.create(a,'pack6')).order_id,before=s.wx.calls.length;
  await s.age(id,30);
  const result=await s.service.checkout(a,id);
  assert.equal(result.kind,undefined);assert.equal(s.wx.calls.length,before);
 });
});
test('exhausted checking is an alarm, not a ticket, and a late complete notice resumes the order',async t=>{
 const s=await ready(t,'pay_wx_limit'),a=await s.account('a1');
 const warn=console.warn,seen=[];console.warn=m=>seen.push(m);t.after(()=>{console.warn=warn;});
 const id=(await s.create(a,'pack6')).order_id,number=id.slice(6);
 await s.service.checkout(a,id);
 s.wx.fault='down';
 for(let i=0;i<8;i++){await s.due(id);await s.service.recover(id);}
 const attempt=await s.attempt(id);
 assert.deepEqual([attempt.review,attempt.due_at],['retry_limit',null]);
 assert.deepEqual(seen,['payment_recovery_exhausted']);
 assert.equal((await s.reviews()).length,0);
 assert.equal(await s.unit.transaction(sc=>sc.payments.unsettled(a.id)),true,'an unfinished check still pauses deactivation');
 s.wx.fault=undefined;s.wx.pay(number);
 assert.equal(await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number))),'accepted');
 assert.equal((await s.order(id)).status,'paid');assert.equal((await s.attempt(id)).review,null);
});
test('unsettled payments are what pause an account deactivation',async t=>{
 const s=await ready(t,'pay_wx_pause'),a=await s.account('a1');
 const unsettled=()=>s.unit.transaction(sc=>sc.payments.unsettled(a.id));
 assert.equal(await unsettled(),false);
 const id=(await s.create(a,'pack6')).order_id;
 assert.equal(await unsettled(),false,'an order that never left is only cancelled with the account');
 await s.service.checkout(a,id);
 assert.equal(await unsettled(),true,'an order that may have been paid pauses it');
 s.wx.pay(id.slice(6));
 s.state.ledgerFails=true;await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(id.slice(6))));
 assert.equal(await unsettled(),true,'a receipt not yet delivered pauses it');
 s.state.ledgerFails=false;await s.service.deliver(id);
 assert.equal(await unsettled(),false,'a delivered order does not');
});
