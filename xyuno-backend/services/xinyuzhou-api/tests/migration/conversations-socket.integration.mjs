import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once,EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { Database } from '../../src/data/database.js';
import { businessSockets } from '../../backend/conversations/socket.mjs';
import { BusinessError } from '../../backend/errors.mjs';
import { temporaryPostgres } from '../helpers/postgres.mjs';

async function peer(url){
 const socket=new WebSocket(url,'xinban.business.v1'),frames=[],waiting=[];
 socket.on('message',(data,binary)=>{
  const frame=binary?{binary:Buffer.from(data)}:JSON.parse(data.toString());frames.push(frame);
  for(const notify of [...waiting])notify();
 });
 socket.on('error',()=>{});
 await once(socket,'open');
 return{socket,frames,send:value=>socket.send(JSON.stringify(value)),wait(predicate,timeout=3000){
  return new Promise((resolve,reject)=>{
   let timer;const check=()=>{const index=frames.findIndex(predicate);if(index<0)return;clearTimeout(timer);waiting.splice(waiting.indexOf(check),1);resolve(frames.splice(index,1)[0]);};
   waiting.push(check);timer=setTimeout(()=>{waiting.splice(waiting.indexOf(check),1);reject(new Error('Socket frame timeout: '+JSON.stringify(frames)));},timeout);check();
  });
 },async close(){if(socket.readyState===WebSocket.CLOSED)return;const closed=once(socket,'close');socket.close();await closed;}};
}
test('conversation WebSocket preserves subscription, audio framing, explicit cancellation and disconnect semantics',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'conversation_socket_migration');await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('alice','tenant','alice')");
 await db.query("INSERT INTO conversations(id,account_id,title,kind,work_snapshot,persona_snapshot,configuration_id) VALUES('conv','alice','会话','character','{\"kind\":\"character\",\"name\":\"角色\",\"content\":{}}','{}','')");
 const account={id:'alice',grants:['history:read','history:write','chat:voice']};
 const detached=new EventEmitter();
 const watches=new Map(),clients=new Set(),cancelled=[],submitted=[];let revoked,blocked=false,authCalls=0,sessionReads=0;
 const identity={authenticate:async()=>{authCalls++;return account;},browserSessions:{watch:(_req,fn)=>{revoked=fn;return()=>{revoked=undefined;};},read:async()=>{sessionReads++;}}};
 const product={enforce:async()=>{if(blocked)throw new BusinessError(403,'account_suspended','账号已停用。');}};
 const jobs={
  async enqueue(a,conversationId,kind,input,requestId){
   submitted.push({a,conversationId,kind,input,requestId});const id='job_'+randomUUID();
   await db.query("INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status) VALUES($1,$2,$3,$4,$5,'fixture',$6,'pending')",[id,a.id,conversationId,requestId,kind,JSON.stringify(input)]);
   return{id,status:'pending',task_status:'queued'};
  },
  async cancel(a,id,key){cancelled.push({a,id,key});await db.query("UPDATE generation_jobs SET status='cancelled' WHERE id=$1",[id]);return{id,status:'cancelled'};},
  watch(a,requestId,notify){watches.set(requestId,notify);return()=>{watches.delete(requestId);detached.emit(requestId);};},
 };
 const sockets=businessSockets({db,identity,jobs,ready:Promise.resolve(),product});
 const server=http.createServer((_req,res)=>res.end());server.on('upgrade',sockets.upgrade);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`ws://127.0.0.1:${server.address().port}/api/v1/ws`;
 t.after(async()=>{for(const client of clients)client.socket.terminate();sockets.close();await new Promise(resolve=>server.close(resolve));await db.close();pg.close();});
 const connect=async(browser=false)=>{const client=await peer(url);clients.add(client);client.send({type:'authenticate',...(browser?{}:{api_key:'fixture-api-key'})});assert.equal((await client.wait(e=>e.type==='session.ready')).protocol,'xinban.business.v1');return client;};
 await t.test('text submission keeps subscribe-before-accepted and persistent event cursor/binary frames',async()=>{
  const client=await connect();client.send({type:'text.submit',request_id:'request-text',conversation_id:'conv',expected_revision:0,text:'你好',audio:true});
  const subscribed=await client.wait(e=>e.type==='task.subscribed');assert.equal(subscribed.request_id,'request-text');
  const accepted=await client.wait(e=>e.type==='task.accepted');assert.equal(accepted.status,'pending');assert.equal(accepted.task_status,'queued');
  assert.deepEqual(submitted[0].input,{expected_revision:0,input:{text:'你好'},audio:true});
  await db.query("INSERT INTO generation_events(job_id,payload) VALUES($1,$2),($1,$3)",[accepted.task_id,JSON.stringify({type:'response.text.delta',text:'回复'}),JSON.stringify({type:'response.audio.data',data:Buffer.from([1,2,3]).toString('base64')})]);
  await db.query("UPDATE generation_jobs SET status='completed',result='{\"done\":true}' WHERE id=$1",[accepted.task_id]);watches.get('request-text')();
  const text=await client.wait(e=>e.type==='response.text.delta');assert.equal(text.request_id,'request-text');assert.equal(typeof text.seq,'number');assert.equal(text.text,'回复');
  assert.deepEqual((await client.wait(e=>e.binary)).binary,Buffer.from([1,2,3]));
  assert.equal((await client.wait(e=>e.type==='task.done')).task_status,'completed');assert.equal(watches.has('request-text'),false);
  client.send({type:'task.subscribe',request_id:'request-text',after_seq:text.seq+1});assert.equal((await client.wait(e=>e.type==='task.done')).status,'completed');
  assert.equal(client.frames.some(e=>e.type==='response.text.delta'),false);await client.close();
 });
 await t.test('disconnect only removes watches; explicit cancel keeps original ws request identity',async()=>{
  const client=await connect();client.send({type:'text.submit',request_id:'request-detach',conversation_id:'conv',expected_revision:0,text:'继续'});
  const accepted=await client.wait(e=>e.type==='task.accepted');const serverDetached=once(detached,'request-detach');await client.close();await serverDetached;assert.equal(watches.has('request-detach'),false);assert.equal(cancelled.length,0);
  assert.equal((await db.query('SELECT status FROM generation_jobs WHERE id=$1',[accepted.task_id])).rows[0].status,'pending');
  const next=await connect();next.send({type:'task.cancel',request_id:'request-detach'});
  assert.equal((await next.wait(e=>e.type==='task.status')).task_status,'cancelled');assert.equal(cancelled[0].key,'ws-cancel:request-detach');await next.close();
 });
 await t.test('audio accumulates binary chunks, preserves upload cancellation and submit payload',async()=>{
  const client=await connect();client.send({type:'audio.start',request_id:'request-audio',conversation_id:'conv',expected_revision:1});
  const ready=await client.wait(e=>e.type==='input.audio.ready');assert.equal(ready.max_bytes,262144);assert.equal(ready.max_audio_ms,30000);
  client.socket.send(Buffer.from([1,2]));client.socket.send(Buffer.from([3,4]));client.send({type:'audio.commit',request_id:'request-audio'});
  const accepted=await client.wait(e=>e.type==='task.accepted');assert.equal(submitted.at(-1).input.input.audio,Buffer.from([1,2,3,4]).toString('base64'));
  await db.query("UPDATE generation_jobs SET status='completed' WHERE id=$1",[accepted.task_id]);
  client.send({type:'audio.start',request_id:'request-discard',conversation_id:'conv',expected_revision:1});await client.wait(e=>e.type==='input.audio.ready');
  const before=cancelled.length;client.send({type:'task.cancel',request_id:'request-discard'});await client.wait(e=>e.type==='task.cancelled');assert.equal(cancelled.length,before);
  client.send({type:'audio.start',request_id:'request-too-large',conversation_id:'conv'});await client.wait(e=>e.type==='input.audio.ready');client.socket.send(Buffer.alloc(262145));
  assert.equal((await client.wait(e=>e.type==='error')).error.code,'input_audio_too_long');await client.close();
 });
 await t.test('ownership failure does not enqueue; browser revocation closes and does not cancel jobs',async()=>{
  const client=await connect(true);const before=submitted.length;
  client.send({type:'text.submit',request_id:'request-foreign',conversation_id:'foreign',text:'拒绝'});
  assert.equal((await client.wait(e=>e.type==='error')).error.code,'not_found');assert.equal(submitted.length,before);
  const closed=once(client.socket,'close');revoked();assert.equal((await closed)[0],1008);assert.equal(cancelled.length,1);
 });
 await t.test('subscription rechecks local account safety before reading persisted events',async()=>{
  const client=await connect(true);client.send({type:'task.subscribe',request_id:'request-audio'});await client.wait(e=>e.type==='task.subscribed');
  blocked=true;const closed=once(client.socket,'close');
  assert.equal((await client.wait(e=>e.type==='error')).error.code,'account_suspended');assert.equal((await closed)[0],1008);blocked=false;
  assert.ok(sessionReads>0);assert.ok(authCalls>=5);
 });
});
