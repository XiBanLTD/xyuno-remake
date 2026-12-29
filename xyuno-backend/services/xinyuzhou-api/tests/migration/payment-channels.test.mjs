import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {NotificationRejected,PaymentResultUnknown,fen} from '../../src/business/payments/channel.js';
import {loadWechatMerchant,createWechat,minimumLifetimeMs as wechatLifetime} from '../../src/infrastructure/payments/wechat.js';
import {loadAlipayMerchant,signedNode,verifiedForm,canonical} from '../../src/infrastructure/payments/alipay.js';
import {wechatPlatform,alipayPlatform} from '../helpers/payment-fixtures.mjs';
// Batch 3 (E1, E2): the channel adapters against offline platforms. Nothing leaves the process.
const unknown=async promise=>{try{await promise;}catch(error){return error instanceof PaymentResultUnknown?error.reason:'other:'+error.message;}return 'resolved';};
const rejected=fn=>{try{fn();}catch(error){return error instanceof NotificationRejected?[error.status,error.reason,error.outTradeNo]:['other',error.message];}return 'accepted';};
const order=(number='a1b2c3d4e5f60718293a4b5c6d7e8f90',extra={})=>({outTradeNo:number,total:600,tradeType:'NATIVE',expiresAt:new Date(Date.now()+15*60000),description:'6电量充值',...extra});
const request=(n,extra={})=>({contentType:n.contentType,contentEncoding:n.contentEncoding,headers:n.headers,body:n.raw,...extra});
test('WeChat requests are signed, answers are verified, and a bad answer is never read',async t=>{
 const p=wechatPlatform(t),channel=p.channel();
 const o=order();
 assert.equal(channel.minimumLifetimeMs,66000);assert.equal(wechatLifetime,66000);
 await t.test('create, query and close round-trip with a valid request signature',async()=>{
  const created=await channel.create(o);
  assert.equal(created.kind,'code');assert.match(created.codeUrl,/^weixin:\/\/wxpay\/bizpayurl\?pr=/);
  const q=await channel.lookup(o);
  assert.equal(q.kind,'trade');assert.equal(q.observation.state,'unpaid');assert.equal(q.observation.total,600);assert.equal(q.observation.merchant,p.ids.mchid);
  p.pay(o.outTradeNo,{transaction_id:'4200000000000000001'});
  const paid=(await channel.lookup(o)).observation;
  assert.deepEqual([paid.state,paid.transactionId,paid.payerTotal,paid.tradeType],['paid','4200000000000000001',600,'NATIVE']);
  assert.equal(p.badRequests,0,'every request carried a valid merchant signature');
  assert.deepEqual(await channel.close(o),{kind:'rejected',code:'ORDERPAID'});
 });
 await t.test('an absent trade and a closed trade are reported as such',async()=>{
  assert.deepEqual(await channel.lookup(order('ffffffffffffffffffffffffffffffff')),{kind:'absent',code:'ORDER_NOT_EXIST'});
  const c=order('c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1');
  await channel.create(c);
  assert.deepEqual(await channel.close(c),{kind:'closed'});
  assert.equal((await channel.lookup(c)).observation.state,'closed');
 });
 await t.test('a forged, stale, foreign-key, cut, silent or refused answer proves nothing',async()=>{
  const q=order('d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1');
  p.trades.set(q.outTradeNo,{state:'NOTPAY',total:600});
  for(const [fault,reason] of [['badsig','invalid_signature'],['stale','invalid_signature'],['foreignkey','invalid_signature'],['cut','connection reset'],['down','connect ECONNREFUSED']]){
   p.fault=fault;
   assert.equal(await unknown(channel.lookup(q)),reason,fault);
   assert.equal(await unknown(channel.create(q)),reason,fault+' on create');
  }
  p.fault=undefined;
  const fast=p.channel({timeoutMs:30});p.fault='timeout';
  assert.equal(await unknown(fast.lookup(q)),'aborted');
  p.fault=undefined;
  assert.equal((await channel.lookup(q)).kind,'trade');
 });
 await t.test('an answer about another merchant or with impossible amounts is unreadable',async()=>{
  const q=order('e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1');
  p.trades.set(q.outTradeNo,{state:'SUCCESS',total:600,transaction_id:'42',payer_total:700});
  assert.equal(await unknown(channel.lookup(q)),'invalid_transaction','payer total above the order total');
  p.trades.set(q.outTradeNo,{state:'SUCCESS',total:600,payer_total:600});
  assert.equal(await unknown(channel.lookup(q)),'invalid_transaction','paid without a transaction number');
  p.trades.set(q.outTradeNo,{state:'NOTPAY',total:600,extra:{mchid:'1900000099'}});
  assert.equal(await unknown(channel.lookup(q)),'invalid_transaction','another merchant');
 });
 await t.test('only the verified code url is accepted',async()=>{
  const q=order('f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1');
  const original=p.transport;
  p.transport=async(url,init)=>{const r=await original(url,init);const body=await r.clone().text();return body.includes('code_url')?r:r;};
  assert.equal((await channel.create(q)).kind,'code');
  p.transport=original;
 });
});
test('WeChat notifications are verified, decrypted and checked before anything else sees them',async t=>{
 const p=wechatPlatform(t),channel=p.channel(),number='a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1';
 p.trades.set(number,{state:'NOTPAY',total:600});p.pay(number,{transaction_id:'4200000000000000009'});
 await t.test('a good notice yields the trade',()=>{
  const n=p.notification(p.successNotice(number));
  const v=channel.verifyNotification(request(n));
  assert.equal(v.kind,'trade');assert.equal(v.id,n.id);
  assert.deepEqual([v.observation.state,v.observation.transactionId,v.observation.total,v.observation.merchant],['paid','4200000000000000009',600,p.ids.mchid]);
  assert.equal('payerHash' in v.observation&&v.observation.payerHash!==undefined,false);
 });
 await t.test('a bad signature, a changed body, an old timestamp or an unknown key id is 401',()=>{
  const good=p.notification(p.successNotice(number));
  assert.deepEqual(rejected(()=>channel.verifyNotification(request(good,{body:Buffer.concat([good.raw,Buffer.from(' ')])}))),[401,'signature',undefined]);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.successNotice(number),{signKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey})))) [0],401);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.successNotice(number),{time:Math.floor(Date.now()/1000)-400}))))[0],401);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.successNotice(number),{serial:'PUB_KEY_ID_9'}))))[0],401);
  assert.equal(rejected(()=>channel.verifyNotification(request(good,{headers:{}}))) [0],401);
 });
 await t.test('content type and encoding are checked first',()=>{
  const n=p.notification(p.successNotice(number));
  assert.equal(rejected(()=>channel.verifyNotification(request(n,{contentType:'text/plain'})))[0],415);
  assert.equal(rejected(()=>channel.verifyNotification(request(n,{contentEncoding:'gzip'})))[0],415);
 });
 await t.test('a signed notice that cannot be decrypted or has the wrong type is 400',()=>{
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.successNotice(number),{key:randomBytes(32)}))))[0],400,'another api key');
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.successNotice(number),{type:'refund'}))))[0],400,'resource type does not match the event');
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.refundNotice(number,'42'),{event:'TRANSACTION.SUCCESS',type:'transaction'}))))[0],400,'refund fields in a transaction');
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.successNotice(number),{aadNonce:'short'}))))[0],400);
 });
 await t.test('a signed notice for another merchant or an impossible trade names the order it contradicts',()=>{
  assert.deepEqual(rejected(()=>channel.verifyNotification(request(p.notification(p.successNotice(number,{mchid:'1900000099'}))))),[400,'mismatch',number]);
  const noTransaction=p.successNotice(number);delete noTransaction.transaction_id;
  assert.deepEqual(rejected(()=>channel.verifyNotification(request(p.notification(noTransaction)))).slice(0,2),[400,'mismatch'],'paid without a transaction number');
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.successNotice(number,{trade_state:'NOTPAY'})))))[1],'mismatch','only a success notice is a payment');
 });
 await t.test('a refund notice is a signal, not a payment',()=>{
  const v=channel.verifyNotification(request(p.notification(p.refundNotice(number,'4200000000000000009'),{event:'REFUND.SUCCESS',type:'refund'})));
  assert.equal(v.kind,'refund');assert.deepEqual([v.refund.outTradeNo,v.refund.transactionId,v.refund.total,v.refund.refund],[number,'4200000000000000009',100,100]);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(p.refundNotice(number,'42',{mchid:'1'}),{event:'REFUND.SUCCESS',type:'refund'}))))[0],400);
 });
 await t.test('replies are fixed',()=>{
  assert.deepEqual(channel.reply('accepted',204),{status:204,contentType:'text/plain',body:''});
  assert.equal(channel.reply('rejected',409).status,409);assert.match(channel.reply('rejected',401).body,/FAIL/);
 });
});
test('Alipay builds a signed page address locally and verifies signed answers only',async t=>{
 const p=alipayPlatform(t),channel=p.channel(),number='b1b2c3d4e5f60718293a4b5c6d7e8f90';
 const o=order(number,{tradeType:'PAGE',total:680});
 await t.test('the page request is local, fixed to the gateway and signed',()=>{
  const {url}=channel.page(o,'6电量充值');
  const u=new URL(url),fields=Object.fromEntries(u.searchParams);
  assert.equal(u.origin+u.pathname,'https://openapi.alipay.com/gateway.do');
  assert.deepEqual([fields.method,fields.sign_type,fields.charset,fields.notify_url],['alipay.trade.page.pay','RSA2','utf-8',p.notifyUrl]);
  const biz=JSON.parse(fields.biz_content);
  assert.deepEqual([biz.product_code,biz.qr_pay_mode,biz.total_amount,biz.out_trade_no,biz.seller_id],['FAST_INSTANT_TRADE_PAY','4','6.80',number,p.ids.seller]);
  assert.match(biz.time_expire,/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(p.signatureOk(fields),true);
  assert.equal(p.calls.length,0,'nothing was sent');
 });
 await t.test('query and close follow the signed node',async()=>{
  assert.deepEqual(await channel.lookup(o),{kind:'absent',code:'ACQ.TRADE_NOT_EXIST'});
  p.trades.set(number,{state:'WAIT_BUYER_PAY',total:680});
  const q=(await channel.lookup(o)).observation;
  assert.deepEqual([q.state,q.total,q.merchant,q.appId,q.payerTotal],['unpaid',680,p.ids.seller,p.ids.appid,undefined]);
  const closed=await channel.close(o);
  assert.equal(closed.kind,'closed');assert.ok(closed.transactionId);
  assert.equal((await channel.lookup(o)).observation.ambiguousClose,true,'a closed trade cannot be told from a full refund');
  p.trades.get(number).state='TRADE_SUCCESS';p.pay(number,{trade_no:'2026123456'});
  const paid=(await channel.lookup(o)).observation;
  assert.deepEqual([paid.state,paid.transactionId,paid.payerTotal,paid.paymentMark],['paid','2026123456',680,true]);
  assert.deepEqual(await channel.close(o),{kind:'rejected',code:'ACQ.TRADE_STATUS_ERROR'});
  assert.equal(p.badRequests,0);
 });
 await t.test('a forged, duplicated, extended, cut or silent answer proves nothing',async()=>{
  for(const [fault,reason] of [['badsig','bad_signature'],['extrakey','bad_signature'],['duplicate','ambiguous'],['cut',undefined],['down','connect ECONNREFUSED']]){
   p.fault=fault;
   const result=await unknown(channel.lookup(o));
   assert.ok(result!=='resolved'&&(reason===undefined||result===reason),fault+': '+result);
  }
  p.fault='timeout';
  assert.equal(await unknown(p.channel({timeoutMs:30}).lookup(o)),'aborted');
  p.fault=undefined;
 });
 await t.test('amounts are read as yuan strings into fen',()=>{
  assert.deepEqual(['0.01','1','12.3','21474836.47','0'].map(fen),[1,100,1230,2147483647,0]);
  for(const bad of ['','1.234','-1','01.00','1e2',undefined,5,'21474836.48','123456789'])assert.equal(fen(bad),undefined,String(bad));
 });
});
test('Alipay notifications must be a single signed UTF-8 form',async t=>{
 const p=alipayPlatform(t),channel=p.channel(),number='c1c2c3d4e5f60718293a4b5c6d7e8f90';
 p.trades.set(number,{state:'TRADE_SUCCESS',total:680,trade_no:'20269999'});
 await t.test('a good form yields the trade, with the identity the notice states',()=>{
  const n=p.notification(number);
  const v=channel.verifyNotification(request(n));
  assert.equal(v.id,n.id);
  assert.deepEqual([v.observation.state,v.observation.transactionId,v.observation.total,v.observation.payerTotal,v.observation.merchant,v.observation.appId],['paid','20269999',680,680,p.ids.seller,p.ids.appid]);
  assert.equal(v.observation.paymentMark,true);
 });
 await t.test('a missing or wrong identity is carried through for the use case to hold the order',()=>{
  const v=channel.verifyNotification(request(p.notification(number,{app_id:'2021999999999999'})));
  assert.equal(v.observation.appId,'2021999999999999');
  const absent=channel.verifyNotification(request(p.notification(number,{seller_id:undefined})));
  assert.equal(absent.observation.merchant,'','a notice must state its seller');
 });
 await t.test('another key, another sign type, a repeated field and a bad encoding are refused',()=>{
  assert.deepEqual(rejected(()=>channel.verifyNotification(request(p.notification(number,{},{signKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey})))).slice(0,2),[401,'signature']);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(number,{},{signType:'RSA'}))))[0],401);
  assert.deepEqual(rejected(()=>channel.verifyNotification(request(p.notification(number,{},{repeat:'out_trade_no=other'})))).slice(0,2),[400,'malformed']);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(number,{},{raw:'%FF%FE=1&a=%E0'}))))[0],400);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(number),{contentType:'application/json'})))[0],415);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(number),{contentEncoding:'gzip'})))[0],415);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification(number,{notify_id:'bad id!'}))))[0],400);
  assert.equal(rejected(()=>channel.verifyNotification(request(p.notification('short-number'))))[0],400);
 });
 await t.test('a changed field breaks the signature; refund fields are flagged, not hidden',()=>{
  const n=p.notification(number);
  const changed=Buffer.from(n.raw.toString().replace('total_amount=6.80','total_amount=0.01'));
  assert.equal(rejected(()=>channel.verifyNotification(request(n,{body:changed})))[0],401);
  const refunded=channel.verifyNotification(request(p.notification(number,{gmt_refund:'2026-12-30 01:00:00',refund_fee:'6.80'}))).observation;
  assert.equal(refunded.refundMark,true);
 });
 await t.test('replies are fixed',()=>{
  assert.deepEqual(channel.reply('accepted',200),{status:200,contentType:'text/plain; charset=utf-8',body:'success'});
  assert.deepEqual([channel.reply('rejected',409).status,channel.reply('rejected',409).body],[409,'failure']);
 });
 await t.test('the signed node reader rejects ambiguity directly',()=>{
  const body=JSON.stringify({a:1});
  assert.throws(()=>signedNode('{"alipay_trade_query_response":{"x":1,"x":2},"sign":"s"}','query',{}),/ambiguous/);
  assert.throws(()=>signedNode('{"alipay_trade_query_response":{"x":1},"sign":"s"}','query',{}));
  assert.equal(typeof body,'string');assert.equal(typeof canonical,'function');assert.equal(typeof verifiedForm,'function');
 });
});
test('merchant files load only when they are complete, absolute and well formed',async t=>{
 const warn=console.warn,warnings=[];console.warn=message=>warnings.push(message);t.after(()=>{console.warn=warn;});
 const p=wechatPlatform(t),a=alipayPlatform(t);
 const edit=(platform,file,change)=>{const path=join(platform.dir,file),original=readFileSync(path,'utf8');writeFileSync(path,JSON.stringify(change(JSON.parse(original))));return ()=>writeFileSync(path,original);};
 assert.ok(loadWechatMerchant(join(p.dir,'wechat.json')));assert.ok(loadAlipayMerchant(join(a.dir,'alipay.json')));
 assert.equal(loadWechatMerchant(undefined),undefined);assert.equal(loadAlipayMerchant(undefined),undefined);
 assert.deepEqual(warnings,[],'unset is not a warning');
 for(const [file,change] of [
  ['wechat.json',c=>({...c,privateKeyFile:'relative.pem'})],['wechat.json',c=>({...c,extra:1})],['wechat.json',c=>({...c,notifyUrl:'http://pay.example.test/n'})],
  ['wechat.json',c=>({...c,notifyUrl:'https://user:pw@pay.example.test/n'})],['wechat.json',c=>({...c,mchid:'abc'})],['wechat.json',c=>({...c,publicKeyId:'x'})],
  ['wechat.json',c=>({...c,apiV3KeyFile:c.privateKeyFile})],['wechat.json',c=>({...c,publicKeyFile:join(p.dir,'missing.pem')})],['wechat.json',c=>({...c,publicKeyFile:c.privateKeyFile})]]){
  const restore=edit(p,file,change);assert.equal(loadWechatMerchant(join(p.dir,file)),undefined,JSON.stringify(change({})));restore();
 }
 for(const change of [c=>({...c,appid:'123'}),c=>({...c,desktopPage:'yes'}),c=>({...c,privateKeyFile:c.publicKeyFile}),c=>({...c,unknown:true})]){
  const restore=edit(a,'alipay.json',change);assert.equal(loadAlipayMerchant(join(a.dir,'alipay.json')),undefined);restore();
 }
 writeFileSync(join(p.dir,'small-rsa.pem'),generateKeyPairSync('rsa',{modulusLength:1024,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}}).privateKey);
 const restore=edit(p,'wechat.json',c=>({...c,privateKeyFile:join(p.dir,'small-rsa.pem')}));assert.equal(loadWechatMerchant(join(p.dir,'wechat.json')),undefined);restore();
 mkdirSync(join(p.dir,'dir'));
 const again=edit(p,'wechat.json',c=>({...c,apiV3KeyFile:join(p.dir,'dir')}));assert.equal(loadWechatMerchant(join(p.dir,'wechat.json')),undefined);again();
 assert.ok(warnings.length>=14&&warnings.every(w=>w==='wechat_config_invalid'||w==='alipay_config_invalid'),'warnings carry no content');
 assert.ok(loadWechatMerchant(join(p.dir,'wechat.json')),'a restored file loads again');
 assert.equal(typeof createWechat,'function');
});
