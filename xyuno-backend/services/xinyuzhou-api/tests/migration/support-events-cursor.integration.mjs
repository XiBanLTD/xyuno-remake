import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {Database} from '../../src/data/database.js';
import {LegacyProductCore} from '../../src/runtime/product-core.js';
import {PgAdminOperationsRepository} from '../../src/data/repositories/product-operations-admin.js';
import {supportSockets} from '../../src/api/product/support-socket.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
// Characterization of the support-event cursor contract (PgAdminOperationsRepository.supportEvents and the admin WebSocket on top of it).
// Pinned: scope (only support_ticket_changed / support_reply, tenant filtered, null tenant sees all), ascending order, page of 100,
// reset when the cursor is ahead of the last visible event or more than 1000 events are pending, resume cursors, and the socket's
// ready / ticket.updated / reset / checkpoint frames including the idle checkpoint every poll.
const setup=async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'support_cursor');
 t.after(async()=>{await db.close();pg.close();});await db.migrate();
 await new LegacyProductCore(db,'support_cursor').migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','one','a1','{}'),('b1','two','b1','{}'),('v1','void','v1','{}'),('g1','big','g1','{}'),('h1','huge','h1','{}')");
 const read=(tenant,after)=>db.transaction(c=>new PgAdminOperationsRepository(c,()=> 'public').supportEvents(tenant,after));
 const add=async(account,kind,resource)=>Number((await db.query('INSERT INTO product_events(account_id,kind,resource_id) VALUES($1,$2,$3) RETURNING seq::text seq',[account,kind,resource])).rows[0].seq);
 return {db,read,add};
};
test('support event pages: scope, order, paging, resume cursors and reset boundaries',async t=>{
 const {db,read,add}=await setup(t);
 await t.test('no events: initial read, cursor 0 is valid, any later cursor is out of range',async()=>{
  assert.deepEqual(await read(null,null),{items:[],cursor:0,reset:false});
  assert.deepEqual(await read('one',0),{items:[],cursor:0,reset:false});
  assert.deepEqual(await read('one',5),{items:[],cursor:0,reset:true});
 });
 const e1=await add('a1','support_ticket_changed','T1'),e2=await add('b1','support_ticket_changed','U1'),e3=await add('a1','like','X'),
  e4=await add('a1','support_reply','T1'),e5=await add('b1','support_reply','U1'),e6=await add('b1','comment','Y');
 await t.test('initial read returns the newest visible support event as the cursor and no items',async()=>{
  assert.deepEqual(await read('one',null),{items:[],cursor:e4,reset:false});
  assert.deepEqual(await read('two',null),{items:[],cursor:e5,reset:false});
  assert.deepEqual(await read(null,null),{items:[],cursor:e5,reset:false},'e6 is not a support event');
  assert.deepEqual(await read('void',null),{items:[],cursor:0,reset:false});
 });
 await t.test('items are the tenant\'s support events after the cursor, ascending, numeric seq',async()=>{
  assert.deepEqual(await read('one',0),{items:[{seq:e1,ticket_id:'T1'},{seq:e4,ticket_id:'T1'}],cursor:e4,reset:false});
  assert.deepEqual(await read('two',0),{items:[{seq:e2,ticket_id:'U1'},{seq:e5,ticket_id:'U1'}],cursor:e5,reset:false});
  assert.deepEqual((await read(null,0)).items.map(x=>x.seq),[e1,e2,e4,e5]);
  assert.deepEqual(await read('one',e1),{items:[{seq:e4,ticket_id:'T1'}],cursor:e4,reset:false});
  assert.deepEqual(await read('one',e3),{items:[{seq:e4,ticket_id:'T1'}],cursor:e4,reset:false},'cursor may sit on a non-support seq');
  assert.deepEqual(await read('one',e2),{items:[{seq:e4,ticket_id:'T1'}],cursor:e4,reset:false},'cursor may sit on another tenant\'s seq');
 });
 await t.test('cursor at the newest visible event is idle; ahead of it is a reset, even when that seq exists elsewhere',async()=>{
  assert.deepEqual(await read('one',e4),{items:[],cursor:e4,reset:false});
  assert.deepEqual(await read('one',e5),{items:[],cursor:e4,reset:true},'e5 belongs to another tenant');
  assert.deepEqual(await read('one',e6),{items:[],cursor:e4,reset:true},'e6 is not a support event');
  assert.deepEqual(await read('one',e6+1000),{items:[],cursor:e4,reset:true});
  assert.deepEqual(await read(null,e5),{items:[],cursor:e5,reset:false});
  assert.deepEqual(await read(null,e6),{items:[],cursor:e5,reset:true});
  assert.deepEqual(await read('void',0),{items:[],cursor:0,reset:false});
  assert.deepEqual(await read('void',1),{items:[],cursor:0,reset:true});
 });
 await t.test('paging: 100 per page, the cursor follows the last item, then idle',async()=>{
  const first=Number((await db.query("SELECT coalesce(max(seq),0)::text n FROM product_events")).rows[0].n);
  await db.query("INSERT INTO product_events(account_id,kind,resource_id) SELECT 'g1',CASE WHEN n%2=0 THEN 'support_reply' ELSE 'support_ticket_changed' END,'T'||n FROM generate_series(1,150) n");
  const one=await read('big',0);assert.equal(one.items.length,100);assert.equal(one.reset,false);
  assert.deepEqual(one.items.map(x=>x.ticket_id),Array.from({length:100},(_,i)=>'T'+(i+1)));
  assert.ok(one.items.every((x,i)=>x.seq>first&&(i===0||x.seq>one.items[i-1].seq)));
  assert.equal(one.cursor,one.items[99].seq);
  const two=await read('big',one.cursor);assert.deepEqual(two.items.map(x=>x.ticket_id),Array.from({length:50},(_,i)=>'T'+(i+101)));
  assert.equal(two.cursor,two.items[49].seq);assert.equal(two.reset,false);
  assert.deepEqual(await read('big',two.cursor),{items:[],cursor:two.cursor,reset:false});
 });
 await t.test('1000 pending events is not a reset; 1001 is, and the reset cursor is the newest visible event',async()=>{
  await db.query("INSERT INTO product_events(account_id,kind,resource_id) SELECT CASE WHEN n%2=0 THEN 'h1' ELSE 'b1' END,'support_reply','H'||n FROM generate_series(1,2000) n");
  const all=(await db.query("SELECT seq::text s FROM product_events WHERE account_id='h1' ORDER BY seq")).rows.map(r=>Number(r.s));assert.equal(all.length,1000);
  const exactly=await read('huge',0);assert.equal(exactly.reset,false);assert.equal(exactly.items.length,100);assert.equal(exactly.cursor,all[99]);
  const extra=await add('h1','support_reply','H-extra');
  assert.deepEqual(await read('huge',0),{items:[],cursor:extra,reset:true});
  const after=await read('huge',all[0]);assert.equal(after.reset,false,'1000 events remain after the first one');assert.equal(after.items.length,100);assert.equal(after.cursor,all[100]);
  assert.deepEqual(await read('huge',extra),{items:[],cursor:extra,reset:false});
 });
 await t.test('a deleted newest event leaves the old cursor out of range',async()=>{
  await db.query('DELETE FROM product_events WHERE seq=$1',[e4]);
  assert.deepEqual(await read('one',e4),{items:[],cursor:e1,reset:true});
  assert.deepEqual(await read('one',e1),{items:[],cursor:e1,reset:false});
  assert.deepEqual(await read('one',null),{items:[],cursor:e1,reset:false});
 });
});
test('support event socket: ready cursor, ordered push without duplicates, resume, reset, idle checkpoint, tenant isolation',async t=>{
 const {db,read,add}=await setup(t);
 const channel=supportSockets(async(token,after)=>({...await read('one',after),actor_id:'op',scope:{tenant_id:'one',access:'tickets'}}),1);
 const server=http.createServer();server.on('upgrade',channel.upgrade);server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{channel.close();await new Promise(r=>server.close(r));});
 const connect=async(after)=>{
  const ws=new WebSocket('ws://127.0.0.1:'+server.address().port),frames=[];ws.on('message',raw=>frames.push(JSON.parse(raw.toString())));await once(ws,'open');
  t.after(()=>ws.terminate());ws.send(JSON.stringify({type:'auth',token:'x'.repeat(16),...(after===undefined?{}:{after_seq:after})}));return {ws,frames};
 };
 const until=async(frames,predicate,message='')=>{const end=Date.now()+8000;while(!predicate()){assert.ok(Date.now()<end,message+JSON.stringify(frames.slice(-5)));await new Promise(r=>setTimeout(r,20));}};
 const pushed=frames=>frames.filter(x=>x.type==='ticket.updated').map(x=>x.seq);
 const scope={tenant_id:'one',access:'tickets'};
 const e1=await add('a1','support_ticket_changed','T1'),e2=await add('b1','support_ticket_changed','U1');
 const live=await connect();
 await until(live.frames,()=>live.frames.some(x=>x.type==='checkpoint'));
 assert.deepEqual(live.frames,[{type:'ready',cursor:e1,version:1,scope},{type:'checkpoint',cursor:e1,version:1,scope}],'history is not replayed');
 await until(live.frames,()=>live.frames.filter(x=>x.type==='checkpoint').length>=2,'idle poll still sends a checkpoint ');
 assert.deepEqual(live.frames.slice(2),[{type:'checkpoint',cursor:e1,version:1,scope}]);
 const e3=await add('a1','support_reply','T1'),e4=await add('b1','support_reply','U1'),e5=await add('a1','support_ticket_changed','T2'),e6=await add('a1','like','Z');
 await until(live.frames,()=>pushed(live.frames).length>=2&&live.frames.at(-1).cursor===e5);
 assert.deepEqual(live.frames.filter(x=>x.type==='ticket.updated'),[{type:'ticket.updated',seq:e3,ticket_id:'T1',version:1,scope},{type:'ticket.updated',seq:e5,ticket_id:'T2',version:1,scope}]);
 await until(live.frames,()=>live.frames.filter(x=>x.type==='checkpoint').length>=4,'later checkpoints ');
 assert.deepEqual(pushed(live.frames),[e3,e5],'repeated polls do not repeat events');
 assert.ok(live.frames.every(x=>x.type!=='reset'));
 const resumed=await connect(e3);
 await until(resumed.frames,()=>resumed.frames.some(x=>x.type==='checkpoint'));
 assert.deepEqual(resumed.frames,[{type:'ready',cursor:e3,version:1,scope},{type:'ticket.updated',seq:e5,ticket_id:'T2',version:1,scope},{type:'checkpoint',cursor:e5,version:1,scope}]);
 const ahead=await connect(e6+500);
 await until(ahead.frames,()=>ahead.frames.some(x=>x.type==='checkpoint'));
 assert.deepEqual(ahead.frames,[{type:'ready',cursor:e6+500,version:1,scope},{type:'reset',cursor:e5,version:1,scope,reason:'cursor_out_of_range'},{type:'checkpoint',cursor:e5,version:1,scope}]);
 const before=pushed(live.frames).length;
 await db.query("INSERT INTO product_events(account_id,kind,resource_id) SELECT 'a1','support_reply','B'||n FROM generate_series(1,130) n");
 await until(live.frames,()=>pushed(live.frames).length>=before+130);
 const burst=live.frames.filter(x=>x.type==='ticket.updated').slice(before);
 assert.deepEqual(burst.map(x=>x.ticket_id),Array.from({length:130},(_,i)=>'B'+(i+1)),'backlog arrives in order across a 100-event page and the next');
 assert.ok(burst.every((x,i)=>i===0||x.seq>burst[i-1].seq));
 assert.equal(new Set(pushed(live.frames)).size,pushed(live.frames).length);
 assert.ok(!pushed(live.frames).includes(e2)&&!pushed(live.frames).includes(e4),'other tenant\'s events are never pushed');
});
