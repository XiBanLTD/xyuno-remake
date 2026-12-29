import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeFixture} from '../helpers/runtime-fixture.mjs';
import {wechatPlatform} from '../helpers/payment-fixtures.mjs';
// Batch 3: the whole path through the real runtime and HTTP server. The WeChat host is answered by the offline platform;
// every other external host is refused, so nothing can leave the process.
const P=1_000_000;
test('a player buys a pack through the API, the platform notifies, and the pack is delivered once',{timeout:60000},async t=>{
 const platform=wechatPlatform(t),saved={fetch:globalThis.fetch,env:{...process.env}},refused=[];
 globalThis.fetch=(url,init)=>{
  const target=String(url);
  if(target.startsWith('https://api.mch.weixin.qq.com'))return platform.transport(target,init);
  if(new URL(target).hostname==='127.0.0.1')return saved.fetch(url,init);
  refused.push(target);return Promise.reject(new Error('no external network in tests'));
 };
 Object.assign(process.env,{PAYMENT_WECHAT_CONFIG_FILE:platform.dir+'/wechat.json',PAYMENT_PROCESSING:'1',PAYMENT_NEW_ORDERS:'1'});
 t.after(()=>{globalThis.fetch=saved.fetch;for(const key of ['PAYMENT_WECHAT_CONFIG_FILE','PAYMENT_PROCESSING','PAYMENT_NEW_ORDERS'])key in saved.env?process.env[key]=saved.env[key]:delete process.env[key];});
 const f=await runtimeFixture(t,{role:'legacy',tokens:['alice','bob']});
 const json=async response=>({status:response.status,body:await response.json().catch(()=>null)});
 const call=(path,options)=>f.request('/api/v1'+path,options).then(json);
 await call('/me');await call('/me',{user:'bob'});
 await f.db.query("INSERT INTO payment_offers(tenant_id,sku,revision,kind,name,amount_minor,base_points,first_bonus_points,regular_bonus_points,channels,updated_by) VALUES('*','pack6',1,'credits','6电量',600,6,2,1,'{wechat}','boss')");
 await t.test('the catalog and the order',async()=>{
  const packs=await call('/points/packs?client=h5');
  assert.equal(packs.status,200);
  assert.deepEqual([packs.body.first_recharge.offer.sku,packs.body.first_recharge.offer.channels],['pack6',['wechat']]);
  const body={sku:'pack6',expected_revision:1,payment:{channel:'wechat',client:'qr'}};
  const key='order-key-0001';
  const created=await call('/points/orders',{method:'POST',body,headers:{'Idempotency-Key':key}});
  assert.equal(created.status,200);
  assert.deepEqual([created.body.status,created.body.channel,created.body.points],['awaiting_payment','wechat',8]);
  const again=await call('/points/orders',{method:'POST',body,headers:{'Idempotency-Key':key}});
  assert.equal(again.body.order_id,created.body.order_id,'the same key returns the original order');
  const other=await call('/points/orders',{method:'POST',body:{...body,expected_revision:2},headers:{'Idempotency-Key':key}});
  assert.equal(other.status,409);assert.equal(other.body.error.code,'idempotency_conflict');
  assert.equal((await f.db.query("SELECT count(*)::int n FROM product_orders WHERE payment_mode='wechat'")).rows[0].n,1);
  assert.equal((await call('/points/orders/'+created.body.order_id,{user:'bob'})).status,404,'another player cannot read it');
  f.order=created.body.order_id;
 });
 await t.test('checkout shows the code once; sync reports nothing paid yet',async()=>{
  const bad=await call('/points/orders/'+f.order+'/checkout',{method:'POST',body:{extra:1}});
  assert.equal(bad.status,400);
  assert.equal((await call('/points/orders/'+f.order+'/checkout',{method:'POST',user:'bob',body:{}})).status,404);
  const code=await call('/points/orders/'+f.order+'/checkout',{method:'POST',body:{}});
  assert.deepEqual([code.status,code.body.kind,code.body.channel],[200,'qr','wechat']);
  assert.equal(platform.calls.filter(c=>c.method==='POST').length,1);
  const synced=await call('/points/orders/'+f.order+'/sync',{method:'POST',body:{}});
  assert.deepEqual([synced.status,synced.body.status,synced.body.payment_review_pending],[200,'awaiting_payment',false]);
 });
 await t.test('an unsettled payment pauses deactivation',async()=>{
  const refusal=await call('/account/deactivation',{method:'POST',body:{confirmation:'DELETE'}});
  assert.deepEqual([refusal.status,refusal.body.error.code],[409,'payment_pending']);
 });
 await t.test('the signed notification pays the order; the credit shows in the wallet',async()=>{
  const number=f.order.slice(6);platform.pay(number);
  const notice=platform.notification(platform.successNotice(number));
  const post=()=>fetch(f.base+'/api/v1/payments/wechat/notify',{method:'POST',headers:{'Content-Type':notice.contentType,...notice.headers},body:notice.raw});
  assert.equal((await post()).status,204);assert.equal((await post()).status,204);
  const order=await call('/points/orders/'+f.order);
  assert.deepEqual([order.body.status,order.body.payer_total_minor,order.body.credited_points],['paid',600,'8']);
  const wallet=await call('/commerce/wallet');
  assert.equal(Number(wallet.body.balance),8*P);
  const history=await call('/points/orders?status=paid');
  assert.deepEqual(history.body.items.map(i=>i.order_id),[f.order]);
 });
 await t.test('after settlement nothing pauses deactivation any more',async()=>{
  const done=await call('/account/deactivation',{method:'POST',body:{confirmation:'DELETE'}});
  assert.equal(done.status,200);
 });
 await t.test('an order that never left is cancelled with the account and its row closed',async()=>{
  const body={sku:'pack6',expected_revision:1,payment:{channel:'wechat',client:'qr'}};
  const made=await call('/points/orders',{user:'bob',method:'POST',body,headers:{'Idempotency-Key':'bob-order-0001'}});
  assert.equal(made.status,200);
  const done=await call('/account/deactivation',{user:'bob',method:'POST',body:{confirmation:'DELETE'}});
  assert.equal(done.status,200);
  const row=(await f.db.query("SELECT o.status,a.state FROM product_orders o JOIN payment_attempts a ON a.order_id=o.id WHERE o.id=$1",[made.body.order_id])).rows[0];
  assert.deepEqual(row,{status:'cancelled',state:'closed'});
 });
 assert.deepEqual(refused,[],'no external host was contacted');
});
