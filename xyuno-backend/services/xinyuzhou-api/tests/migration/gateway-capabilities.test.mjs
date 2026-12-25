import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {upstreamJson} from '../../src/infrastructure/http/gateway-capabilities.js';
// 真实装配中账号凭据总是非空，空凭据只能在这里直接验证：旧实现照样发出 Authorization: Bearer 头，不做拦截。
test('upstreamJson 在凭据缺失或为空时仍发出 Bearer 头，并保持 503 错误形态',async t=>{
 const seen=[];
 const server=http.createServer((req,res)=>{
  seen.push(req.headers);
  if(req.url==='/fail'){res.writeHead(500);res.end('{}');return;}
  res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const upstream='http://127.0.0.1:'+server.address().port;
 assert.deepEqual(await upstreamJson(upstream,{credential:'sk-x'},'/ok'),{ok:true});
 assert.equal(seen.at(-1).authorization,'Bearer sk-x');
 assert.deepEqual(await upstreamJson(upstream,{},'/ok'),{ok:true});
 assert.equal(seen.at(-1).authorization,'Bearer undefined');
 await upstreamJson(upstream,{credential:''},'/ok');
 assert.ok(seen.at(-1).authorization.startsWith('Bearer'),'空字符串凭据仍带 Bearer 前缀');
 for(const headers of seen)assert.equal(headers['x-xinban-service-token'],undefined);
 await assert.rejects(upstreamJson(upstream,{credential:'sk-x'},'/fail'),{status:503,code:'gateway_unavailable',message:'暂时无法连接服务，请稍后重试。'});
});
