import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once,EventEmitter} from 'node:events';
import {WebSocket} from 'ws';
import {productSockets} from '../../backend/product/socket.mjs';
import {BusinessError} from '../../backend/errors.mjs';
async function peer(url){const socket=new WebSocket(url,'xinban.social.v1'),frames=[],events=new EventEmitter();socket.on('message',raw=>{frames.push(JSON.parse(raw.toString()));events.emit('frame');});socket.on('error',()=>{});await once(socket,'open');return{socket,send:value=>socket.send(JSON.stringify(value)),async frame(type){for(;;){const i=frames.findIndex(row=>row.type===type);if(i>=0)return frames.splice(i,1)[0];await Promise.race([once(events,'frame'),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error('missing '+type)),2000);timer.unref();})]);}}};}
test('social socket migration preserves eager permission checks, batch cursors and revocation',async t=>{
 const lifecycle=new EventEmitter(),clients=[],watches=new Map();let next=0,authenticateCount=0,enforceCount=0,reads=0,readFailure=false,denied=false,revoked;
 const identity={authenticate:async()=>{authenticateCount++;if(denied)throw new BusinessError(403,'permission_denied','denied');return{id:'author',grants:['history:read']};},browserSessions:{watch:(_request,expire)=>{revoked=expire;return()=>{revoked=undefined;};},read:async()=>{reads++;}}};
 let rows=[];
 const product={flushLikeNotifications:async()=>{},watchEvents:(_id,wake)=>{const id=++next;watches.set(id,wake);return()=>{watches.delete(id);lifecycle.emit('unwatch');};},enforce:async()=>{enforceCount++;},readEvents:async(_account,after)=>{if(readFailure)throw new Error('private internal detail');return rows.filter(row=>Number(row.seq)>after).slice(0,100);}};
 const sockets=productSockets({identity,product,ready:Promise.resolve()}),server=http.createServer();server.on('upgrade',sockets.upgrade);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url='ws://127.0.0.1:'+server.address().port+'/social/ws';
 t.after(async()=>{for(const p of clients)p.socket.terminate();sockets.close();await new Promise(resolve=>server.close(resolve));});
 const open=async()=>{const p=await peer(url);clients.push(p);return p;};
 const close=async p=>{const detached=once(lifecycle,'unwatch'),closed=once(p.socket,'close');p.socket.close();await Promise.all([detached,closed]);};
 await t.test('ping remains available before authentication and malformed cursor closes as policy violation',async()=>{
  const p=await open();p.send({type:'ping'});assert.equal((await p.frame('pong')).type,'pong');const closed=once(p.socket,'close');p.send({type:'authenticate',api_key:'key',after_seq:-1});assert.equal((await closed)[0],1008);assert.equal(watches.size,0);
 });
 await t.test('initial cursor, 100-event backlog and eager authorization retain event order',async()=>{
  rows=Array.from({length:102},(_,i)=>({seq:String(i+1),kind:'message',payload:{text:String(i+1)}}));const p=await open(),before=authenticateCount;p.send({type:'authenticate',api_key:'key',after_seq:1});assert.equal((await p.frame('session.ready')).protocol,'xinban.social.v1');
  const events=[];for(let i=0;i<101;i++)events.push(await p.frame('social.event'));assert.deepEqual(events.map(e=>Number(e.seq)),Array.from({length:101},(_,i)=>i+2));assert.ok(authenticateCount>=before+3);assert.ok(enforceCount>=2);assert.equal(reads,0);await close(p);assert.equal(watches.size,0);
 });
 await t.test('cookie session reads are checked before events and logout revokes watcher',async()=>{
  rows=[{seq:'103',kind:'message'}];const p=await open();p.send({type:'authenticate',after_seq:102});await p.frame('session.ready');await p.frame('social.event');assert.ok(reads>=2);const closed=once(p.socket,'close'),detached=once(lifecycle,'unwatch');revoked();assert.equal((await closed)[0],1008);await detached;assert.equal(watches.size,0);
 });
 await t.test('event delivery reauthorization denies revoked upstream permission',async()=>{
  rows=[];const p=await open();p.send({type:'authenticate',api_key:'key',after_seq:103});await p.frame('session.ready');denied=true;rows=[{seq:'104',kind:'message'}];for(const wake of watches.values())wake();const closed=once(p.socket,'close');assert.equal((await p.frame('error')).error.code,'social_unavailable');assert.equal((await closed)[0],1008);denied=false;
 });
 await t.test('service failure sends generic error and retryable close code without private details',async()=>{
  rows=[];readFailure=true;const p=await open();p.send({type:'authenticate',api_key:'key'});await p.frame('session.ready');const closed=once(p.socket,'close');const error=await p.frame('error');assert.equal(error.error.code,'social_unavailable');assert.ok(!JSON.stringify(error).includes('private internal detail'));assert.equal((await closed)[0],1013);readFailure=false;
 });
});
