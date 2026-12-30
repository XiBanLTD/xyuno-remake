import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeFixture} from '../helpers/runtime-fixture.mjs';
import {wechatPlatform,alipayPlatform} from '../helpers/payment-fixtures.mjs';
// Batch 3: the pages the player reads, through the real runtime and HTTP server. Both platforms are offline; every other external host is refused.
test('the catalog follows the page that asks, the history is a window, and the alipay page needs the desktop request',{timeout:60000},async t=>{
 const wx=wechatPlatform(t),ali=alipayPlatform(t),saved={fetch:globalThis.fetch,env:{...process.env}},refused=[];
 globalThis.fetch=(url,init)=>{
  const target=String(url);
  if(target.startsWith('https://api.mch.weixin.qq.com'))return wx.transport(target,init);
  if(target.startsWith('https://openapi.alipay.com'))return ali.transport(target,init);
  if(new URL(target).hostname==='127.0.0.1')return saved.fetch(url,init);
  refused.push(target);return Promise.reject(new Error('no external network in tests'));
 };
 const keys=['PAYMENT_WECHAT_CONFIG_FILE','PAYMENT_ALIPAY_CONFIG_FILE','PAYMENT_PROCESSING','PAYMENT_NEW_ORDERS'];
 Object.assign(process.env,{PAYMENT_WECHAT_CONFIG_FILE:wx.dir+'/wechat.json',PAYMENT_ALIPAY_CONFIG_FILE:ali.dir+'/alipay.json',PAYMENT_PROCESSING:'1',PAYMENT_NEW_ORDERS:'1'});
 t.after(()=>{globalThis.fetch=saved.fetch;for(const key of keys)key in saved.env?process.env[key]=saved.env[key]:delete process.env[key];});
 const f=await runtimeFixture(t,{role:'legacy',tokens:['alice']});
 const call=(path,options)=>f.request('/api/v1'+path,options).then(async response=>({status:response.status,body:await response.json().catch(()=>null)}));
 await call('/me');
 await f.db.query("INSERT INTO payment_offers(tenant_id,sku,revision,kind,name,amount_minor,base_points,first_bonus_points,regular_bonus_points,channels,updated_by) VALUES('*','pack6',1,'credits','6电量',600,6,2,1,'{wechat,alipay}','boss')");
 const body=channel=>({sku:'pack6',expected_revision:1,payment:{channel,client:'qr'}});
 await t.test('Alipay is offered, and orderable, only to the desktop page',async()=>{
  const phone=await call('/points/packs?client=h5');
  assert.deepEqual([phone.body.first_recharge.offer.channels,phone.body.first_recharge.offer.alipay_page],[['wechat'],undefined]);
  const desktop=await call('/points/packs?client=h5&alipay_page=1');
  assert.deepEqual([desktop.body.first_recharge.offer.channels,desktop.body.first_recharge.offer.alipay_page],[['wechat','alipay'],true]);
  const duplicated=await call('/points/packs?client=h5&alipay_page=1&alipay_page=1');
  assert.deepEqual(duplicated.body.first_recharge.offer.channels,['wechat'],'a repeated parameter is not the desktop request');
  const refused=await call('/points/orders',{method:'POST',body:body('alipay'),headers:{'Idempotency-Key':'ali-order-0001'}});
  assert.deepEqual([refused.status,refused.body.error.code],[409,'offer_changed']);
  const made=await call('/points/orders?client=h5&alipay_page=1',{method:'POST',body:body('alipay'),headers:{'Idempotency-Key':'ali-order-0002'}});
  assert.deepEqual([made.status,made.body.channel,made.body.status],[200,'alipay','awaiting_payment']);
  f.order=made.body.order_id;
 });
 await t.test('the original order is returned whole while it holds its pack',async()=>{
  const checkout=await call('/points/orders/'+f.order+'/checkout?client=h5&alipay_page=1',{method:'POST',body:{}});
  assert.deepEqual([checkout.status,checkout.body.kind],[200,'alipay_page']);
  await f.db.query("ALTER TABLE payment_attempts DISABLE TRIGGER payment_attempt_frozen");
  await f.db.query("UPDATE payment_attempts SET expires_at=clock_timestamp()-interval '1 second' WHERE order_id=$1",[f.order]);
  await f.db.query("ALTER TABLE payment_attempts ENABLE TRIGGER payment_attempt_frozen");
  const held=await call('/points/packs?client=h5&alipay_page=1');
  assert.deepEqual([held.body.first_recharge_used,held.body.first_recharge.offer,held.body.pending_first_orders.map(o=>o.order_id)],[false,undefined,[f.order]]);
  assert.deepEqual(held.body.display.find(i=>i.sku==='pack6').channels,[]);
 });
 await t.test('the pages read what the runtime reports',async()=>{
  assert.equal((await call('/wallet/sources')).body.recharge_shortfall,'0');
  const capabilities=await call('/capabilities');
  assert.equal(capabilities.body.v1023.deferred_routes.includes('inviteReward'),false);
  assert.deepEqual([capabilities.body.business.payments.mode,capabilities.body.business.payments.real_payment],['merchant',true]);
 });
 await t.test('the history is one window, newest first; the record names the first order',async()=>{
  const now=await call('/points/order-history?limit=20');
  assert.deepEqual([now.status,now.body.window,now.body.earlier_window,now.body.total,now.body.items.map(o=>o.order_id),now.body.next_cursor],[200,'0',null,1,[f.order],null]);
  assert.match(now.body.from,/^\d{4}-\d{2}-\d{2}$/);
  assert.equal((await call('/points/order-history?status=paid')).body.items.length,0,'nothing is delivered yet');
  assert.equal((await call('/points/order-history?window=999')).status,400);
  assert.equal((await call('/points/order-history?window=-1')).status,400);
  const record=await call('/points/first-recharge-record');
  assert.deepEqual([record.status,record.body.order.order_id,record.body.item],[200,f.order,null],'the sandbox answer of batch 2 is still there beside it');
 });
 assert.deepEqual(refused,[],'no external host was contacted');
});
