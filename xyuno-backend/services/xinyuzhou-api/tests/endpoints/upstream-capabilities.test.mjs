import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// 固定 GET /api/v1/capabilities 读取上游 /gateway/v1/capabilities 的行为：请求头、10 秒超时、
// redirect:'error'、非 2xx 先取消 body、传输失败与非法 JSON 的错误形态。
// 走完整装配，供 upstreamJson 搬迁前后对照，不代表这些行为是理想设计。
const gone={error:{code:'gateway_unavailable',message:'暂时无法连接服务，请稍后重试。'}};
test('上游 capabilities 读取：Bearer 凭据、无服务令牌头、10 秒超时、禁止跳转、非 2xx 取消 body',async t=>{
 let mode,statusCode=500,seen=[],finalHits=0,statusClosed,hangClosed;
 const f=await endpointFixture(t,'upstream_capabilities',{upstreamHandler(req,res){
  if(req.url==='/gateway/v1/capabilities-final'){finalHits++;res.writeHead(200,{'Content-Type':'application/json'});res.end('{"text":true,"via":"redirect"}');return true;}
  if(req.url!=='/gateway/v1/capabilities')return false;
  seen.push({method:req.method,headers:{...req.headers}});
  if(mode==='ok'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"text":true,"audio_input":true,"marker":"direct"}');return true;}
  if(mode==='redirect'){res.writeHead(302,{Location:'/gateway/v1/capabilities-final'});res.end();return true;}
  if(mode==='status'){
   // 响应头与一段 body 已发出但 body 不结束：客户端不取消就不会断开连接。
   res.writeHead(statusCode,{'Content-Type':'application/json'});res.write('{"partial":');
   statusClosed=once(res,'close');return true;}
  if(mode==='hang'){hangClosed=once(req.socket,'close');return true;}
  if(mode==='destroy'){req.socket.destroy();return true;}
  if(mode==='badjson'){res.writeHead(200,{'Content-Type':'application/json'});res.end('not json');return true;}
  return false;
 }});
 await f.account('alice');
 const capabilities=expect=>f.call('GET','/api/v1/capabilities',undefined,{actor:'alice',...expect});
 const reset=next=>{mode=next;seen=[];finalHits=0;};
 await t.test('成功：只带 Authorization: Bearer 用户凭据，不带服务令牌等头',async()=>{
  reset('ok');
  const body=await capabilities({verify:r=>assert.equal(r.marker,'direct')});
  assert.equal(body.text,true);
  assert.equal(seen.length,1);
  assert.equal(seen[0].method,'GET');
  assert.equal(seen[0].headers.authorization,'Bearer '+f.tokens.alice);
  for(const name of ['x-xinban-service-token','x-xinban-billing-purpose','x-xinban-configuration','idempotency-key','content-type'])
   assert.equal(seen[0].headers[name],undefined,name);
 });
 await t.test('redirect:error：上游 302 不被跟随，报 503 gateway_unavailable',async()=>{
  reset('redirect');
  assert.deepEqual(await capabilities({status:503,code:'gateway_unavailable'}),gone);
  assert.equal(seen.length,1);
  assert.equal(finalHits,0);
 });
 for(const status of [500,404]){
  await t.test(`非 2xx（${status}）：先取消 body 再报 503，上游连接随之关闭`,async()=>{
   reset('status');statusCode=status;
   assert.deepEqual(await capabilities({status:503,code:'gateway_unavailable'}),gone);
   await Promise.race([statusClosed,new Promise((_,reject)=>setTimeout(()=>reject(new Error('上游 body 没有被取消')),2000).unref())]);
  });
 }
 await t.test('传输失败：连接被重置报 503 gateway_unavailable',async()=>{
  reset('destroy');
  assert.deepEqual(await capabilities({status:503,code:'gateway_unavailable'}),gone);
 });
 await t.test('超时：请求 AbortSignal.timeout(10000)，到期后中止并报 503',{timeout:30000},async()=>{
  reset('hang');
  // 只把 10000ms 的超时缩短到 200ms；其他时长保持原样。请求在约 200ms 内被中止，说明它用的正是 10 秒超时。
  const original=AbortSignal.timeout.bind(AbortSignal);
  const spy=mock.method(AbortSignal,'timeout',ms=>original(ms===10000?200:ms));
  const started=performance.now();
  try{assert.deepEqual(await capabilities({status:503,code:'gateway_unavailable'}),gone);}finally{spy.mock.restore();}
  const elapsed=performance.now()-started;
  assert.ok(elapsed>=150&&elapsed<1500,'超时耗时 '+elapsed);
  await Promise.race([hangClosed,new Promise((_,reject)=>setTimeout(()=>reject(new Error('超时后上游连接没有被中止')),2000).unref())]);
 });
 await t.test('200 但 body 不是 JSON：不被转换成 503，沿用当前的服务端错误',async()=>{
  reset('badjson');
  const result=await capabilities({status:500});
  assert.notEqual(result?.error?.code,'gateway_unavailable');
 });
});
