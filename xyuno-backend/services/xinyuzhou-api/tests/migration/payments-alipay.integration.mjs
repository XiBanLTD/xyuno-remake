import test from 'node:test';
import assert from 'node:assert/strict';
import {paymentStack,P} from '../helpers/payment-stack.mjs';
// Batch 3 (E2): the Alipay page flow. The request is signed here and never sent; the platform only answers queries and closes.
async function ready(t,schema){
 const s=await paymentStack(t,{schema});
 await s.offer('pack6');
 return s;
}
const page=async(s,a,id)=>{const r=await s.service.checkout(a,id);assert.equal(r.kind,'alipay_page');return r;};
test('a page payment is issued without a request, and a signed success notice pays it once',async t=>{
 const s=await ready(t,'pay_ali_flow'),a=await s.account('a1');
 const order=await s.create(a,'pack6','alipay');
 const id=order.order_id,number=id.slice(6);
 assert.equal(order.channel,'alipay');
 await t.test('the checkout commits the issue mark and returns a signed address; nothing is sent',async()=>{
  const r=await page(s,a,id);
  assert.deepEqual([r.channel,r.payment_client,r.order_id,r.amount_minor],['alipay','qr',id,600]);
  const url=new URL(r.url),fields=Object.fromEntries(url.searchParams);
  assert.equal(url.origin,'https://openapi.alipay.com');assert.equal(s.ali.signatureOk(fields),true);
  const biz=JSON.parse(fields.biz_content);
  assert.deepEqual(['order_'+biz.out_trade_no,biz.total_amount,biz.qr_pay_mode],[id,'6.00','4']);
  assert.equal(Date.parse(r.expires_at),Date.parse(biz.time_expire.replace(' ','T')+'+08:00'),'the page and the order end together');
  assert.equal(s.ali.calls.length,0);
  const attempt=await s.attempt(id);
  assert.equal(attempt.state,'issued');assert.ok(attempt.issued_at);
  assert.equal((await page(s,a,id)).order_id,id,'asking again signs again, still locally');
  assert.equal(s.ali.calls.length,0);
 });
 await t.test('a progress notice changes nothing',async()=>{
  s.ali.trades.set(number,{state:'WAIT_BUYER_PAY',total:600});
  assert.equal(await s.notify(s.ali,'alipay',s.ali.notification(number,{trade_status:'WAIT_BUYER_PAY',buyer_pay_amount:'0.00',gmt_payment:undefined})),'accepted');
  assert.equal((await s.attempt(id)).state,'issued');assert.equal((await s.receipts()).length,0);
 });
 await t.test('a success notice pays and delivers once; replays and syncs are accepted',async()=>{
  const trade=s.ali.pay(number);
  const notice=s.ali.notification(number);
  assert.equal(await s.notify(s.ali,'alipay',notice),'accepted');
  assert.equal(await s.notify(s.ali,'alipay',notice),'accepted');
  assert.equal(await s.notify(s.ali,'alipay',s.ali.notification(number)),'accepted','a new notice id for the same trade is a replay of the fact');
  const [receipt]=await s.receipts();
  assert.deepEqual([receipt.transaction_id,receipt.payer_total],[trade,600]);
  assert.equal((await s.order(id)).status,'paid');
  assert.deepEqual(await s.credits(id),{n:1,amount:String(8*P)});
  assert.equal((await s.service.sync(a,id)).status,'paid');
  assert.equal(await s.balance(a),8*P);
  const entry=(await s.db.query(`SELECT reason FROM ${s.billing.schema}.entries WHERE operation_id=$1`,['adjust:order:'+id])).rows[0];
  assert.equal(entry.reason,'alipay_topup');
 });
});
test('a notice that disagrees with the original order, or a closed trade after payment, holds the order',async t=>{
 const s=await ready(t,'pay_ali_hold');
 const hold=async(name,change,expectedReason,kind,{pay=true}={})=>{
  const a=await s.account(name),id=(await s.create(a,'pack6','alipay')).order_id,number=id.slice(6);
  await page(s,a,id);s.ali.trades.set(number,{state:'WAIT_BUYER_PAY',total:600});if(pay)s.ali.pay(number);
  const outcome=await s.notify(s.ali,'alipay',s.ali.notification(number,change));
  assert.equal(outcome,'conflict',name);
  assert.equal((await s.attempt(id)).review,expectedReason,name);
  const [review]=await s.reviews("order_id='"+id+"'");
  assert.deepEqual([review.kind,review.evidence.reason],[kind,expectedReason],name);
  assert.equal(await s.balance(a),0,name);assert.equal((await s.receipts()).length,0,name+' no receipt');
  return {a,id,number};
 };
 await hold('amount',{total_amount:'0.01',buyer_pay_amount:'0.01'},'identity_or_amount','discrepancy');
 await hold('app',{app_id:'2021999999999999'},'identity_or_amount','discrepancy');
 await hold('seller',{seller_id:'2088999999999999'},'identity_or_amount','discrepancy');
 await hold('payer',{buyer_pay_amount:'9.99'},'payer_amount','discrepancy');
 await hold('currency',{trans_currency:'USD'},'identity_or_amount','discrepancy');
 await hold('refund',{gmt_refund:'2026-12-30 10:00:00',refund_fee:'6.00'},'refund','refund_signal');
 await hold('closed',{trade_status:'TRADE_CLOSED',gmt_payment:undefined,buyer_pay_amount:'0.00'},'closed_unconfirmed','refund_signal',{pay:false});
 await hold('closedpaid',{trade_status:'TRADE_CLOSED'},'closed_after_payment','refund_signal');
 await hold('unknownstate',{trade_status:'TRADE_WEIRD'},'unrecognised_status','discrepancy');
 await t.test('a different sign type or key is refused before any order is read',async()=>{
  const a=await s.account('forged'),id=(await s.create(a,'pack6','alipay')).order_id,number=id.slice(6);
  await page(s,a,id);s.ali.trades.set(number,{state:'TRADE_SUCCESS',total:600});
  const {NotificationRejected}=await import('../../src/business/payments/channel.js');
  const forged=s.ali.notification(number,{},{signType:'RSA'});
  assert.throws(()=>s.map.get('alipay').verifyNotification({contentType:forged.contentType,headers:{},body:forged.raw}),error=>error instanceof NotificationRejected&&error.status===401);
  assert.equal((await s.attempt(id)).review,null);assert.equal((await s.reviews("order_id='"+id+"'")).length,0);
 });
});
test('two alipay orders claiming one trade number stop each other; an old credit is kept',async t=>{
 const s=await ready(t,'pay_ali_contest'),a=await s.account('a1'),b=await s.account('b1');
 const ia=(await s.create(a,'pack6','alipay')).order_id,ib=(await s.create(b,'pack6','alipay')).order_id;
 await page(s,a,ia);await page(s,b,ib);
 s.ali.trades.set(ia.slice(6),{state:'WAIT_BUYER_PAY',total:600});const trade=s.ali.pay(ia.slice(6),{trade_no:'2026555'});s.ali.trades.set(ib.slice(6),{state:'TRADE_SUCCESS',total:600,trade_no:'2026555'});
 assert.equal(await s.notify(s.ali,'alipay',s.ali.notification(ia.slice(6))),'accepted');
 assert.equal((await s.credits(ia)).n,1);
 assert.equal(await s.notify(s.ali,'alipay',s.ali.notification(ib.slice(6))),'conflict');
 assert.equal(trade,'2026555');
 assert.equal((await s.credits(ia)).n,1,'the delivered order keeps its credit');assert.equal((await s.credits(ib)).n,0);
 assert.deepEqual((await s.reviews()).map(r=>[r.order_id,r.kind]).sort(),[[ia,'trade_contested'],[ib,'trade_contested']].sort());
 assert.equal((await s.attempt(ia)).review,'receipt_mismatch');assert.equal((await s.attempt(ib)).review,'duplicate_reference');
 assert.equal((await s.receipts()).length,1);
 const racing=await Promise.all(Array.from({length:6},()=>s.service.deliver(ib)));
 assert.deepEqual(racing,Array(6).fill(false),'a stopped order is never delivered');
});
test('queries settle the order, and an unknown or unreadable answer never releases the number',async t=>{
 const s=await ready(t,'pay_ali_query'),a=await s.account('a1');
 const id=(await s.create(a,'pack6','alipay')).order_id,number=id.slice(6);
 await page(s,a,id);
 await t.test('before the deadline a trade the channel does not know yet is only slow',async()=>{
  await s.due(id);await s.service.recover(id);
  const attempt=await s.attempt(id);
  assert.deepEqual([attempt.state,attempt.failures,attempt.last_result,attempt.review],['issued',0,'ACQ.TRADE_NOT_EXIST',null]);
 });
 await t.test('forged, extended, duplicated and cut answers are retried, never believed',async()=>{
  s.ali.trades.set(number,{state:'TRADE_SUCCESS',total:600,trade_no:'2026777',payer_total:600});
  let expected=0;
  for(const fault of ['badsig','extrakey','duplicate','cut','down']){
   await s.due(id);s.ali.faults.push(fault);await s.service.recover(id);
   const attempt=await s.attempt(id);expected=Math.min(7,expected+1);
   assert.deepEqual([attempt.failures,attempt.review,attempt.last_result],[expected,null,'response_unknown'],fault);
   assert.equal((await s.order(id)).status,'pending',fault);
  }
 });
 await t.test('a signed paid answer is received and delivered',async()=>{
  await s.due(id);await s.service.recover(id);
  assert.equal((await s.order(id)).status,'paid');
  assert.equal((await s.credits(id)).n,1);
  assert.equal(s.ali.badRequests,0);
 });
});
test('after the deadline an unpaid alipay order is closed only with a matching signed answer',async t=>{
 const s=await ready(t,'pay_ali_expiry'),a=await s.account('a1');
 await t.test('unpaid: queried, closed and cancelled; the closed trade is the one that was queried',async()=>{
  const id=(await s.create(a,'pack6','alipay')).order_id,number=id.slice(6);
  await page(s,a,id);s.ali.trades.set(number,{state:'WAIT_BUYER_PAY',total:600});
  await s.age(id,-3);await s.due(id);await s.service.recover(id);
  assert.deepEqual(s.ali.calls.map(c=>c.method),['alipay.trade.query','alipay.trade.close']);
  assert.deepEqual([(await s.attempt(id)).state,(await s.order(id)).status],['closed','cancelled']);
 });
 await t.test('a trade unknown to the channel after the deadline is retried, not cancelled',async()=>{
  const b=await s.account('b1'),id=(await s.create(b,'pack6','alipay')).order_id;
  await page(s,b,id);await s.age(id,-3);await s.due(id);await s.service.recover(id);
  const attempt=await s.attempt(id);
  assert.deepEqual([attempt.state,attempt.failures,(await s.order(id)).status],['issued',1,'pending']);
 });
 await t.test('a payment seen by the close attempt is found and delivered',async()=>{
  const c=await s.account('c1'),id=(await s.create(c,'pack6','alipay')).order_id,number=id.slice(6);
  await page(s,c,id);s.ali.trades.set(number,{state:'WAIT_BUYER_PAY',total:600});
  await s.age(id,-3);await s.due(id);
  const original=s.ali.transport;
  s.ali.transport=async(url,init)=>{const fields=Object.fromEntries(new URLSearchParams(init.body));if(fields.method==='alipay.trade.query'){const r=await original(url,init);s.ali.pay(number);return r;}return original(url,init);};
  s.map.set('alipay',s.ali.channel());
  await s.service.recover(id);
  assert.notEqual((await s.order(id)).status,'cancelled');
  await s.due(id);await s.service.recover(id);
  assert.equal((await s.order(id)).status,'paid');assert.equal((await s.credits(id)).n,1);
 });
});
