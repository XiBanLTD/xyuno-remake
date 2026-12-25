import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {PgSupportOperatorStore} from '../../src/data/repositories/support-operator.js';
import {runtimeFixture} from '../helpers/runtime-fixture.mjs';
// 固定组合根里 support 事件推送的四个行为，走完整装配（createXinyuzhouServer）：
//  1. 先 await ready，再鉴权（HTTP 内部读取与 WS 都是）；
//  2. HTTP 读取在分发后再鉴权一次，只比对 id 与 tenant_id，不一致返回 403「权限已变更。」；
//  3. WS 每次读取只鉴权一次；
//  4. 返回页的 actor_id 总是被鉴权得到的 actor.id 覆盖。
// 不要与 runtime/business-admin.ts 的同类代码对照合并：那里还比对 role，且经 peer 转发。
const token='mk-ops-'+'b'.repeat(64),digest=createHash('sha256').update(token).digest('hex');
const page={items:[],cursor:0,reset:false,scope:{tenant_id:'tenant-a',access:'tickets'}};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const settled=promise=>{let done=false;promise.then(()=>{done=true},()=>{done=true});return ()=>done;};
const until=async(predicate,message,ms=5000)=>{const end=Date.now()+ms;while(!predicate()){assert.ok(Date.now()<end,message);await wait(20);}};
const socketPath='/admin/v1/product/tickets/events/ws';
function open(f){
 const socket=new WebSocket(f.base.replace('http','ws')+socketPath),frames=[],closed=once(socket,'close');
 socket.on('message',raw=>frames.push(JSON.parse(raw.toString())));
 return {socket,frames,closed,opened:once(socket,'open')};
}
test('support 事件推送：ready 先于鉴权、HTTP 二次鉴权、WS 单次鉴权、actor_id 覆盖',async t=>{
 const trace=[],inputs=[];
 const f=await runtimeFixture(t,{upstreamHandler:(req)=>{if(req.url==='/api/bootstrap')trace.push('bootstrap');return false;}});
 await f.db.query("INSERT INTO review_ticket_operators(id,tenant_id,digest,disabled,expires_at) VALUES('reviewer','tenant-a',$1,false,now()+interval '1 hour')",[digest]);
 const reset=()=>f.db.query("UPDATE review_ticket_operators SET id='reviewer',tenant_id='tenant-a',disabled=false,expires_at=now()+interval '1 hour' WHERE digest=$1",[digest]);
 // hooks 在第 n 次 store.find 取到结果之后、返回之前执行，用来模拟两次鉴权之间的变化。
 const instrument=(t,{hooks=[],reply}={})=>{
  trace.length=0;inputs.length=0;
  const find=PgSupportOperatorStore.prototype.find;
  t.mock.method(PgSupportOperatorStore.prototype,'find',async function(value){trace.push('auth');const result=await find.call(this,value);await hooks.shift()?.();return result;});
  const handle=f.server.business.product.adminHandle;
  t.mock.method(f.server.business.product,'adminHandle',async function(input){trace.push('dispatch');inputs.push(input);return reply?reply(input):handle.call(this,input);});
 };
 await t.test('HTTP：鉴权、分发、再鉴权，返回页带鉴权得到的 actor_id',async t=>{
  instrument(t);
  const result=await f.server.business.supportEventsForToken(token,null);
  assert.deepEqual(result,{...page,actor_id:'reviewer'});
  assert.deepEqual(trace,['auth','dispatch','auth']);
  trace.length=0;inputs.length=0;
  await f.server.business.supportEventsForToken(token,7);
  assert.equal(inputs[0].url.searchParams.get('after_seq'),'7','after 作为 after_seq 传给分发');
  assert.deepEqual([inputs[0].method,inputs[0].path,inputs[0].body,inputs[0].requestId],['GET','/admin/v1/product/tickets/events',{},undefined]);
  assert.deepEqual(inputs[0].actor,{id:'reviewer',tenant_id:'tenant-a',role:'admin',access:'review_tickets'});
 });
 await t.test('HTTP：页里自带的 actor_id 被鉴权得到的 actor.id 覆盖',async t=>{
  instrument(t,{reply:async()=>({...page,actor_id:'spoofed'})});
  assert.equal((await f.server.business.supportEventsForToken(token,null)).actor_id,'reviewer');
 });
 await t.test('HTTP：两次鉴权之间 id 变化，返回 403 permission_denied「权限已变更。」',async t=>{
  instrument(t,{hooks:[()=>f.db.query("UPDATE review_ticket_operators SET id='reviewer-2' WHERE digest=$1",[digest])]});
  try{await assert.rejects(f.server.business.supportEventsForToken(token,null),{status:403,code:'permission_denied',message:'权限已变更。'});}finally{await reset();}
  assert.deepEqual(trace,['auth','dispatch','auth']);
 });
 await t.test('HTTP：两次鉴权之间 tenant_id 变化，返回 403 permission_denied「权限已变更。」',async t=>{
  instrument(t,{hooks:[()=>f.db.query("UPDATE review_ticket_operators SET tenant_id='tenant-b' WHERE digest=$1",[digest])]});
  try{await assert.rejects(f.server.business.supportEventsForToken(token,null),{status:403,code:'permission_denied',message:'权限已变更。'});}finally{await reset();}
 });
 await t.test('HTTP：两次鉴权之间口令被停用，第二次鉴权的 401 原样抛出',async t=>{
  instrument(t,{hooks:[()=>f.db.query('UPDATE review_ticket_operators SET disabled=true WHERE digest=$1',[digest])]});
  try{await assert.rejects(f.server.business.supportEventsForToken(token,null),{status:401,code:'unauthorized'});}finally{await reset();}
  assert.deepEqual(trace,['auth','dispatch','auth']);
 });
 await t.test('HTTP：口令格式无效或不存在时在分发前返回 401，不分发',async t=>{
  instrument(t);
  await assert.rejects(f.server.business.supportEventsForToken('bad',null),{status:401,code:'unauthorized'});
  assert.deepEqual(trace,[]);
  await assert.rejects(f.server.business.supportEventsForToken('mk-ops-'+'c'.repeat(64),null),{status:401,code:'unauthorized'});
  assert.deepEqual(trace,['auth']);
 });
 await t.test('WS：每次读取只鉴权一次（先鉴权再分发，分发后不再鉴权）',async t=>{
  instrument(t);
  const client=open(f);t.after(()=>client.socket.terminate());await client.opened;
  client.socket.send(JSON.stringify({type:'auth',token:'mk-root-fixture',after_seq:0}));
  await until(()=>client.frames.some(frame=>frame.type==='checkpoint'),JSON.stringify(client.frames));
  assert.deepEqual(client.frames.map(frame=>frame.type),['ready','checkpoint']);
  assert.deepEqual(trace,['bootstrap','dispatch']);
  assert.deepEqual(inputs[0].actor,{id:'operator-root',role:'superadmin',tenant_id:null});
  assert.equal(inputs[0].url.searchParams.get('after_seq'),'0');
  client.socket.close();await client.closed;
 });
 await t.test('WS：页里自带的 actor_id 被鉴权得到的 actor.id 覆盖（以连接日志的 admin_id 为准）',async t=>{
  instrument(t,{reply:async()=>({...page,scope:{tenant_id:null,access:'tickets'},actor_id:'spoofed'})});
  const logs=[];const log=console.log;
  t.mock.method(console,'log',(...args)=>{logs.push(args[0]);return log.apply(console,args);});
  const client=open(f);t.after(()=>client.socket.terminate());await client.opened;
  client.socket.send(JSON.stringify({type:'auth',token:'mk-root-fixture'}));
  await until(()=>client.frames.some(frame=>frame.type==='checkpoint'),JSON.stringify(client.frames));
  client.socket.close();await client.closed;
  const record=()=>logs.map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(item=>item?.api_id==='GET '+socketPath&&item.admin_id!==undefined);
  await until(()=>record(),'连接日志未输出');
  assert.equal(record().admin_id,'operator-root');
 });
});
test('support 事件推送：ready 未完成时先等待，不先鉴权',async t=>{
 const trace=[];
 const f=await runtimeFixture(t,{blockMigrations:true,upstreamHandler:(req)=>{if(req.url==='/api/bootstrap')trace.push('bootstrap');return false;}});
 const find=PgSupportOperatorStore.prototype.find;
 t.mock.method(PgSupportOperatorStore.prototype,'find',async function(value){trace.push('auth');return find.call(this,value);});
 const pending=f.server.business.supportEventsForToken('bad',null),isSettled=settled(pending);
 const client=open(f);t.after(()=>client.socket.terminate());await client.opened;
 client.socket.send(JSON.stringify({type:'auth',token:'mk-root-fixture'}));
 await wait(500);
 assert.equal(isSettled(),false,'ready 前 HTTP 读取不应已被鉴权拒绝');
 assert.deepEqual(trace,[],'ready 前不发起任何鉴权');
 assert.equal(client.socket.readyState,WebSocket.OPEN);
 assert.deepEqual(client.frames,[]);
 await f.release();
 await assert.rejects(pending,{status:401,code:'unauthorized'});
 await until(()=>client.frames.some(frame=>frame.type==='checkpoint'),'ready 后 WS 开始推送：'+JSON.stringify(client.frames));
 assert.deepEqual(trace.slice(0,1),['bootstrap']);
});
