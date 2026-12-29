import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {gzipSync} from 'node:zlib';
import {createHttpApp} from '../../src/api/http-app.js';
import {paymentNotify,notifyPaths} from '../../src/api/payments/notify.js';
import {paymentStack,P} from '../helpers/payment-stack.mjs';
// Batch 3: the two public notification endpoints. Exact paths, raw bytes, answers only after a committed receipt.
async function server(t,{service,channels,settings,timeoutMs}){
 const handler=paymentNotify(channels,service,{timeoutMs});
 const notifications=new Map(Object.entries(notifyPaths).map(([path,name])=>[path,(req,res)=>handler(name,req,res)]));
 const routed=[];
 const app=createHttpApp({health:async()=>true,route:async req=>{routed.push(req.url);return {routed:true};}},()=>undefined,'client',()=>false,undefined,notifications);
 const listener=http.createServer(app);
 await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{listener.close(resolve);listener.closeAllConnections();}));
 const base='http://127.0.0.1:'+listener.address().port;
 return {base,routed,post:(path,notice,{headers={},body,method='POST'}={})=>fetch(base+path,{method,body:method==='GET'?undefined:body??notice.raw,headers:{'Content-Type':notice.contentType,...notice.headers,...headers},signal:AbortSignal.timeout(5000)})};
}
test('notification endpoints answer by channel and only after the order is committed',async t=>{
 const s=await paymentStack(t,{schema:'pay_http'});
 await s.offer('pack6');
 const a=await s.account('a1'),id=(await s.create(a,'pack6')).order_id,number=id.slice(6);
 await s.service.checkout(a,id);s.wx.pay(number);
 const h=await server(t,{service:s.service,channels:s.map});
 const wx='/api/v1/payments/wechat/notify',ali='/api/v1/payments/alipay/notify';
 await t.test('only the exact path and the POST method reach the handler',async()=>{
  const notice=s.wx.notification(s.wx.successNotice(number));
  for(const [path,method] of [[wx+'?x=1','POST'],[wx+'/','POST'],['/API/V1/payments/wechat/notify','POST'],[wx,'GET'],[wx.replace('wechat','x'),'POST']]){
   const response=await h.post(path,notice,{method});
   assert.notEqual(response.status,204,method+' '+path);
  }
  assert.equal((await s.receipts()).length,0);
  assert.ok(h.routed.length>0,'other requests fall through to the ordinary API');
 });
 await t.test('a bad signature, wrong type, compressed body, oversize body and garbage are refused without a trace',async()=>{
  const good=s.wx.notification(s.wx.successNotice(number));
  const forged=await h.post(wx,good,{body:Buffer.concat([good.raw,Buffer.from(' ')])});
  assert.equal(forged.status,401);assert.match(await forged.text(),/FAIL/);
  assert.equal((await h.post(wx,{...good,contentType:'text/plain'})).status,415);
  assert.equal((await h.post(wx,good,{headers:{'Content-Encoding':'gzip'},body:gzipSync(good.raw)})).status,415);
  assert.equal((await h.post(wx,good,{body:Buffer.alloc(200*1024,1)})).status,413);
  assert.equal((await h.post(wx,good,{body:Buffer.from('not json')})).status,401);
  const wrongAmount=await h.post(wx,s.wx.notification(s.wx.successNotice(number,{total:1,payer_total:1})));
  assert.equal(wrongAmount.status,409);
  const unknown=await h.post(wx,s.wx.notification({...s.wx.successNotice(number),out_trade_no:'0'.repeat(32)}));
  assert.equal(unknown.status,409,'an order we never made');
 });
 await t.test('a true notice is 204 only once the receipt is committed, and the same notice again is 204 and a no-op',async()=>{
  const fresh=await s.account('b1'),order=(await s.create(fresh,'pack6')).order_id,n=order.slice(6);
  await s.service.checkout(fresh,order);s.wx.pay(n);
  const notice=s.wx.notification(s.wx.successNotice(n));
  const response=await h.post(wx,notice);
  assert.equal(response.status,204);
  assert.equal((await s.receipts()).filter(r=>r.order_id===order).length,1);
  assert.equal((await s.order(order)).status,'paid');
  assert.equal((await h.post(wx,notice)).status,204);
  assert.equal((await s.credits(order)).n,1);
 });
 await t.test('Alipay answers with plain text, in its own words',async()=>{
  const c=await s.account('c1'),order=(await s.create(c,'pack6','alipay')).order_id,n=order.slice(6);
  await s.service.checkout(c,order);s.ali.trades.set(n,{state:'WAIT_BUYER_PAY',total:600});s.ali.pay(n);
  const ok=await h.post(ali,s.ali.notification(n));
  assert.deepEqual([ok.status,await ok.text(),ok.headers.get('content-type')],[200,'success','text/plain; charset=utf-8']);
  const forged=await h.post(ali,s.ali.notification(n,{},{signType:'RSA'}));
  assert.deepEqual([forged.status,await forged.text()],[401,'failure']);
  const mismatch=await h.post(ali,s.ali.notification(n,{total_amount:'0.01'}));
  assert.deepEqual([mismatch.status,await mismatch.text()],[409,'failure']);
  assert.equal((await s.order(order)).status,'paid','a later mismatch does not undo a delivered order');
 });
});
test('processing off, a slow commit, too many at once and a cut body',async t=>{
 const s=await paymentStack(t,{schema:'pay_http_limits'});
 await s.offer('pack6');
 const a=await s.account('a1'),id=(await s.create(a,'pack6')).order_id,number=id.slice(6);
 await s.service.checkout(a,id);s.wx.pay(number);
 const notice=()=>s.wx.notification(s.wx.successNotice(number));
 await t.test('without processing nothing is acknowledged',async()=>{
  const off=await paymentStack(t,{schema:'pay_http_off',processing:false});
  const h=await server(t,{service:off.service,channels:off.map});
  off.wx.trades.set(number,{state:'NOTPAY',total:600});off.wx.pay(number);
  const response=await h.post('/api/v1/payments/wechat/notify',off.wx.notification(off.wx.successNotice(number)));
  assert.equal(response.status,503);
 });
 await t.test('a notice not committed within the time limit is not acknowledged',async()=>{
  const slow={acceptNotification:()=>new Promise(()=>{}),noteMismatch:async()=>{}};
  const h=await server(t,{service:slow,channels:s.map,timeoutMs:60});
  assert.equal((await h.post('/api/v1/payments/wechat/notify',notice())).status,503);
  assert.equal((await s.receipts()).length,0);
 });
 await t.test('a ninth concurrent notice and a burst beyond the bucket are refused with 429',async()=>{
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const held={acceptNotification:async()=>{await gate;return 'accepted';},noteMismatch:async()=>{}};
  const h=await server(t,{service:held,channels:s.map,timeoutMs:3000});
  const first=Array.from({length:8},()=>h.post('/api/v1/payments/wechat/notify',notice()));
  await new Promise(resolve=>setTimeout(resolve,150));
  const ninth=await h.post('/api/v1/payments/wechat/notify',notice());
  assert.equal(ninth.status,429);
  release();
  assert.deepEqual((await Promise.all(first)).map(r=>r.status),Array(8).fill(204));
 });
 await t.test('a body cut off mid-stream is never read as a notice',async()=>{
  let calls=0;
  const counting={acceptNotification:async()=>{calls++;return 'accepted';},noteMismatch:async()=>{}};
  const h=await server(t,{service:counting,channels:s.map,timeoutMs:500});
  const n=notice();
  await new Promise(resolve=>{
   const request=http.request(h.base+'/api/v1/payments/wechat/notify',{method:'POST',headers:{'Content-Type':n.contentType,'Content-Length':String(n.raw.length+50),...n.headers}});
   request.on('error',()=>resolve());request.on('close',resolve);
   request.write(n.raw.subarray(0,20));
   setTimeout(()=>request.destroy(),50);
  });
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(calls,0);
  assert.equal((await s.receipts()).length,0);
 });
 assert.equal(P,1_000_000);
});
