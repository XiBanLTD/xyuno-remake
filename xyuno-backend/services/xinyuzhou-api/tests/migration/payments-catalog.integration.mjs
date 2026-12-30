import test from 'node:test';
import assert from 'node:assert/strict';
import {paymentStack,P} from '../helpers/payment-stack.mjs';
// Batch 3: what the player's pages read. The catalog, the held original orders, the month-card state and the history windows.
const code=async promise=>{try{await promise;}catch(error){return error.code;}return undefined;};
test('Alipay is offered only to the desktop page, and a held order keeps its pack out of the sellable list',async t=>{
 const s=await paymentStack(t,{schema:'pay_catalog'});
 await s.offer('pack6');await s.offer('plain',{first_bonus_points:0,regular_bonus_points:0,base_points:10,amount_minor:1000});
 const a=await s.account('a1');
 const catalog=(account,options)=>s.unit.transaction(sc=>s.service.catalog(sc,account,false,options));
 await t.test('without the desktop request the channel is absent and the order is refused',async()=>{
  const phone=await catalog(a,{web:true,desktop:false});
  assert.deepEqual(phone.first_recharge.offer.channels,['wechat']);
  assert.equal('alipay_page' in phone.first_recharge.offer,false);
  const desktop=await catalog(a,{desktop:true,web:true});
  assert.deepEqual([desktop.first_recharge.offer.channels,desktop.first_recharge.offer.alipay_page],[['wechat','alipay'],true]);
  assert.equal(await code(s.unit.transaction(sc=>s.service.createOrder(sc,a,{sku:'plain',expected_revision:1,payment:{channel:'alipay',client:'qr'}},false,{desktop:false}))),'offer_changed');
  const made=await s.unit.transaction(sc=>s.service.createOrder(sc,a,{sku:'plain',expected_revision:1,payment:{channel:'alipay',client:'qr'}},false,{desktop:true}));
  assert.equal(made.channel,'alipay');
 });
 await t.test('a first-gift order that may have been paid is returned whole, not as a pack',async()=>{
  const order=await s.create(a,'pack6','wechat');
  await s.service.checkout(a,order.order_id);
  await s.age(order.order_id,-1);
  const held=await catalog(a,{web:true,desktop:false});
  assert.deepEqual([held.first_recharge.offer,held.first_recharge_used,held.items.some(i=>i.sku==='pack6')],[undefined,false,false]);
  assert.deepEqual(held.pending_first_orders.map(o=>[o.order_id,o.sku,o.status,o.first_recharge,o.points,o.payment_review_pending]),[[order.order_id,'pack6','awaiting_payment',true,8,false]]);
  assert.equal(held.first_recharge.pending_order.order_id,order.order_id);
  assert.deepEqual(held.display.find(i=>i.sku==='pack6').channels,[],'the web grid keeps the card, with nothing to pay with');
  assert.deepEqual(held.display.find(i=>i.sku==='plain').channels,['wechat']);
 });
});
test('the month-card state follows what the account holds',async t=>{
 const s=await paymentStack(t,{schema:'pay_catalog_member'});
 await s.billing.wallets.publishBenefits('boss',{expected_revision:0,daily_plan:true,opening:0,daily:20,free_rounds:20,tiers:[{id:'vip',name:'月卡',opening:5,daily:10,unlimited:true}]});
 await s.offer('vip',{kind:'membership',base_points:0,first_bonus_points:0,regular_bonus_points:0,days:30,amount_minor:3000});
 const a=await s.account('a1');
 const read=()=>s.unit.transaction(sc=>s.service.catalog(sc,a,true,{web:true}));
 const before=await read();
 assert.deepEqual([before.membership_mode,before.current_sku,before.valid_until,before.active_tiers,before.daily_plan],['by_sku',undefined,null,[],true]);
 assert.deepEqual(before.ordinary,{opening:0,daily:20,free_rounds:20});
 const item=before.items[0];
 assert.deepEqual([item.sku,item.duration_days,item.purchase_allowed,item.term_mode,item.free_unlimited,item.channel],['vip',30,true,'sku_renewal',true,'merchant']);
 assert.deepEqual([item.reward_policy.opening.points,item.reward_policy.daily.points,item.reward_policy.daily.bucket,item.reward_policy.daily_limit,item.reward_policy.renewal],[5,10,'timed_general',31,'each_payment']);
 const order=await s.create(a,'vip','alipay',{membership:true});
 await s.service.checkout(a,order.order_id);
 const number=order.order_id.slice(6);
 s.ali.trades.set(number,{state:'WAIT_BUYER_PAY',total:3000});s.ali.pay(number);
 assert.equal(await s.notify(s.ali,'alipay',s.ali.notification(number)),'accepted');
 const after=await read();
 assert.deepEqual(after.active_tiers.map(t=>[t.sku,t.name,t.daily_points]),[['vip','月卡',10]]);
 assert.equal(after.current_sku,'vip');
 assert.ok(Date.parse(after.valid_until)>Date.now()+29*86400000);
 assert.equal(Date.parse(after.valid_until)-Date.parse(after.warning_at),48*3600000);
});
test('the history is read one six-month window at a time, and the first-recharge record names the order that used the gift',async t=>{
 const s=await paymentStack(t,{schema:'pay_history'});
 await s.offer('pack6');await s.offer('plain',{first_bonus_points:0,regular_bonus_points:0,base_points:10,amount_minor:1000});
 const a=await s.account('a1'),b=await s.account('b1');
 const pay=async(account,sku)=>{
  const order=await s.create(account,sku,'wechat');
  await s.service.checkout(account,order.order_id);
  const number=order.order_id.slice(6);s.wx.pay(number);
  await s.notify(s.wx,'wechat',s.wx.notification(s.wx.successNotice(number)));
  return order.order_id;
 };
 const first=await pay(a,'pack6'),second=await pay(a,'plain'),third=await pay(a,'pack6');
 const open=await s.create(a,'plain','wechat');
 await s.db.query("UPDATE product_orders SET created_at=now()-interval '8 months' WHERE id=$1",[first]);
 const window=(account,query)=>s.unit.transaction(sc=>s.service.window(sc,account.id,{window:0,paid:false,limit:20,offset:0,...query}));
 await t.test('this window lists the newer orders, with a pointer to the earlier one',async()=>{
  const now=await window(a,{});
  assert.deepEqual(now.items.map(o=>o.order_id).sort(),[open.order_id,second,third].sort());
  assert.deepEqual([now.total,now.window,now.earlier_window],[3,'0','1']);
  assert.match(now.from,/^\d{4}-\d{2}-\d{2}$/);
  const earlier=await window(a,{window:1});
  assert.deepEqual([earlier.items.map(o=>o.order_id),earlier.total,earlier.earlier_window],[[first],1,null]);
 });
 await t.test('"paid" keeps only delivered orders, and a page is cut by the cursor',async()=>{
  const paid=await window(a,{paid:true});
  assert.deepEqual(paid.items.map(o=>o.status),['paid','paid']);
  assert.equal(paid.items.some(o=>o.order_id===open.order_id),false);
  const one=await window(a,{limit:1});
  assert.deepEqual([one.items.length,one.next_cursor],[1,'1']);
  assert.equal((await window(a,{limit:1,offset:2})).next_cursor,null);
  assert.deepEqual((await window(b,{})).items,[],'another account sees nothing');
 });
 await t.test('the first-recharge record is the order that used the gift, for this account only',async()=>{
  const record=await s.unit.transaction(sc=>s.service.firstRecord(sc,a.id,null));
  assert.deepEqual([record.order.order_id,record.order.first_recharge,record.order.status],[first,true,'paid']);
  assert.equal(record.order.credited_points,'8');
  assert.equal((await s.unit.transaction(sc=>s.service.firstRecord(sc,b.id,null))).order,undefined);
  assert.equal(await s.balance(a),(8+10+7)*P);
 });
});
