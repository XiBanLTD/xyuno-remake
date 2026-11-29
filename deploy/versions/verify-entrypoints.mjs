// Uses the existing private local management credentials. No synthetic identity
// resolver, user SK or bypass is installed. Does not create or reply to tickets.
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {request as httpRequest} from 'node:http';
const require=createRequire(new URL('../../xyuno-backend/services/xinyuzhou-api/package.json',import.meta.url));
const {WebSocket}=require('ws');
const v0Token=readFileSync(new URL('../../.runtime/business-v0-local/admin.token',import.meta.url),'utf8').trim();
const rootToken=readFileSync(new URL('../../.runtime/docker-versions/secrets/v1_root_token',import.meta.url),'utf8').trim();
const results=[];
const record=(name,details={})=>{results.push({name,passed:true,...details});console.log('PASS '+name);};
async function request(version,path,{token,method='GET',body,browser=false,origin}={}) {
 const port=version==='v0'?22800:22801,host=version+'.localhost:'+port;
 const payload=body?JSON.stringify(body):undefined;
 const {response,raw}=await new Promise((resolve,reject)=>{
  const req=httpRequest({hostname:'127.0.0.1',port,path,method,headers:{Host:host,...(token?{Authorization:'Bearer '+token}:{}),...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{}),...(browser?{'X-Xyuno-Business-Session':'1','Sec-Fetch-Site':'same-origin',Origin:origin||'http://'+host}:{})}},res=>{
   const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({response:{status:res.statusCode,headers:new Headers(Object.entries(res.headers).flatMap(([k,v])=>Array.isArray(v)?v.map(value=>[k,value]):v===undefined?[]:[[k,v]]))},raw:Buffer.concat(chunks).toString('utf8')}));
  });
  req.on('error',reject);req.setTimeout(15000,()=>req.destroy(Error('HTTP timeout')));req.end(payload);
 });
 let value;try{value=JSON.parse(raw);}catch{value=null;}
 return {response,value};
}
for(const [path,name] of [['/business-targets/v0/auth/bootstrap','v0 authenticated legacy bootstrap'],['/business-targets/v0/product/session','v0 authenticated legacy session'],['/business-targets/v0/product/tickets?limit=10','v0 support list via external authority'],['/business-targets/v0/product/work-orders?limit=10','v0 independent archive list']]) {
 const {response}=await request('v0',path,{token:v0Token});assert.equal(response.status,200,name);record(name,{status:response.status});
}
const login=await request('v1','/api/admin-auth/login/token',{method:'POST',body:{token:rootToken},browser:true});
assert.equal(login.response.status,200,'v1 browser root-token exchange');
const token=login.value?.session_token;assert.match(token,/^ams-/);
const cookie=login.response.headers.get('set-cookie');assert.match(cookie||'',/^xyuno_biz_session_/);assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Strict/);
record('v1 browser login and scoped HttpOnly cookie',{status:200});
for(const path of ['/api/admin-auth/me','/admin/v1/product/session','/admin/v1/product/overview','/admin/v1/product/prompts','/admin/v1/product/work-orders?limit=10']) {
 const {response}=await request('v1',path,{token});assert.equal(response.status,200,'v1 '+path);record('v1 authenticated '+path,{status:200});
}
const wrongOrigin=await request('v1','/api/admin-auth/me',{method:'POST',browser:true,origin:'http://v0.localhost:22800'});
assert.equal(wrongOrigin.response.status,403);record('cross-host browser origin refused',{status:403});
for(const [version,path,foreignToken] of [['v0','/business-targets/v0/product/session',token],['v1','/admin/v1/product/session',v0Token]]) {
 const {response}=await request(version,path,{token:foreignToken});assert.ok([401,403].includes(response.status));record(version+' refuses other version bearer',{status:response.status});
}
for(const [version,path] of [['v0','/admin/v1/product/session'],['v1','/business-targets/v0/product/session']]) {
 const {response}=await request(version,path);assert.equal(response.status,404);record(version+' blocks opposite API namespace',{status:404});
}
for(const [version,credential] of [['v0',v0Token],['v1',token]]) {
 const frames=[];
 await new Promise((resolve,reject)=>{
  const port=version==='v0'?22800:22801;
  const ws=new WebSocket('ws://127.0.0.1:'+port+(version==='v0'?'/business-targets/v0':'/admin/v1')+'/product/tickets/events/ws',{headers:{Host:version+'.localhost:'+port},origin:'http://'+version+'.localhost:'+port});
  const timer=setTimeout(()=>{ws.terminate();reject(Error(version+' support WS checkpoint timed out'));},12000);
  ws.on('error',reject);ws.on('open',()=>ws.send(JSON.stringify({type:'auth',token:credential})));
  ws.on('message',raw=>{const frame=JSON.parse(raw);frames.push(frame);if(frame.type==='checkpoint'){clearTimeout(timer);ws.close();resolve();}});
  ws.on('close',()=>{clearTimeout(timer);if(!frames.some(f=>f.type==='checkpoint'))reject(Error(version+' support WS closed before checkpoint'));});
 });
 assert.equal(frames[0].type,'ready');assert.equal(frames[0].version,version==='v0'?0:1);record(version+' authenticated support WS ready/checkpoint',{frames:frames.map(f=>f.type)});
}
const logout=await request('v1','/api/admin-auth/logout',{token,method:'POST',body:{},browser:true});assert.equal(logout.response.status,200);
const after=await request('v1','/admin/v1/product/session',{token});assert.ok([401,403].includes(after.response.status));record('v1 revoked session refused after logout',{status:after.response.status});
const destination=new URL('../../.runtime/docker-versions/',import.meta.url);mkdirSync(destination,{recursive:true});
writeFileSync(new URL('entrypoint-verification.json',destination),JSON.stringify({results,limitations:['v0 external user gateway in existing local harness is not real production identity; no user identity closure claimed','v1 upstream gateway, resource adapters and full control-plane are external/unverified','this check does not create/reply to customer tickets or use a browser engine']},null,2)+'\n');
