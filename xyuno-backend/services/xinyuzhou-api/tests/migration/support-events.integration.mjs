import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {WebSocket} from 'ws';
import {Database} from '../../src/data/database.js';
import {LegacyProductCore} from '../../src/runtime/product-core.js';
import {creatorSupportMethods} from '../../src/runtime/product-operations.js';
import {PgAdminOperationsRepository} from '../../src/data/repositories/product-operations-admin.js';
import {SupportOperatorAuthorization} from '../../src/business/auth/support-operator.js';
import {PgSupportOperatorStore} from '../../src/data/repositories/support-operator.js';
import {adminOperationMethods} from '../../src/runtime/product-operations-admin.js';
import {AdminAuthorizationController} from '../../src/api/auth/admin-authorization.js';
import {createAdminIngress} from '../../src/api/router.js';
import {legacyAsync} from '../../src/api/failures.js';
import {supportSockets} from '../../src/api/product/support-socket.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';

test('support events commit with HTTP business writes, isolate tenants, resume and revoke admin WS',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'support_events');
 t.after(async()=>{await db.close();pg.close();});await db.migrate();
 const core=new LegacyProductCore(db,'support_fixture');await core.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a','one','a','{}'),('b','two','b','{}')");
 const host={db,events:{channel:'support_fixture'},thread:async()=>{}};
 const invoke=(method,body,params=[],id='a')=>db.transaction(c=>creatorSupportMethods[method].call(host,c,{account:{id},method:'POST',body,params,query:new URLSearchParams()}));
 const read=(tenant,after)=>db.transaction(c=>new PgAdminOperationsRepository(c,()=> 'public').supportEvents(tenant,after));
 const ticket=await invoke('tickets',{subject:'fixture',text:'private body'});
 const first=await read('one',0);assert.equal(first.items.length,1);assert.equal(first.items[0].ticket_id,ticket.id);assert.equal(JSON.stringify(first).includes('private body'),false);
 await invoke('tickets',{subject:'other',text:'secret'},[],'b');assert.equal((await read('one',0)).items.length,1);assert.equal((await read(null,0)).items.length,2);
 await assert.rejects(db.transaction(async c=>{await creatorSupportMethods.ticketReply.call(host,c,{account:{id:'a'},body:{text:'rollback'},params:[ticket.id]});throw Error('rollback');}));assert.equal((await read('one',0)).items.length,1);
 const c1=await db.connect(),c2=await db.connect();
 try{
  await c1.query('BEGIN');await core.event(c1,'a','support_ticket_changed',ticket.id,{});
  assert.equal((await read('one',0)).items.length,1,'uncommitted event hidden');
  await c2.query('BEGIN');let completed=false;const second=core.event(c2,'b','support_ticket_changed','other',{}).then(()=>{completed=true;});
  await new Promise(r=>setTimeout(r,75));assert.equal(completed,false,'global event lock lasts until commit');
  await c1.query('COMMIT');await second;await c2.query('COMMIT');
 }finally{c1.release();c2.release();}
 const resumed=await read('one',first.cursor);assert.equal(resumed.items.length,1);assert.ok(resumed.items[0].seq>first.cursor);assert.equal((await read('one',resumed.cursor)).items.length,0);
 assert.equal((await read('one',999999)).reset,true);
 const token='mk-ops-'+'a'.repeat(64);await db.query("INSERT INTO review_ticket_operators(id,tenant_id,digest,disabled,expires_at) VALUES('reviewer','one',$1,false,now()+interval '1 hour')",[createHash('sha256').update(token).digest('hex')]);
 const auth=new SupportOperatorAuthorization(new PgSupportOperatorStore(db));
 const adminHost={db,event:(c,...args)=>core.event(c,...args)};
 const ingress=createAdminIngress(new AdminAuthorizationController({},token=>legacyAsync(()=>auth.authenticate(token))),undefined,
   input=>adminOperationMethods.adminHandle.call(adminHost,input));
 const httpServer=http.createServer(async(req,res)=>{
   try{const data=await ingress(req,new URL(req.url,'http://localhost'),{},res);res.setHeader('content-type','application/json');res.end(JSON.stringify(data));}
   catch(error){res.writeHead(error.status??500);res.end(JSON.stringify({code:error.code}));}
 });httpServer.listen(0,'127.0.0.1');await once(httpServer,'listening');
 t.after(()=>new Promise(r=>httpServer.close(r)));
 const request=path=>fetch(`http://127.0.0.1:${httpServer.address().port}/admin/v1/product/${path}`,{headers:{authorization:'Bearer '+token}});
 assert.equal((await (await request('session')).json()).principal.access,'review_tickets');
 const detail=await request('tickets/'+ticket.id);assert.equal(detail.status,200);assert.equal((await detail.json()).messages[0].text,'private body');
 const foreign=(await db.query("SELECT id FROM product_tickets WHERE account_id='b'")).rows[0].id;
 assert.equal((await request('tickets/'+foreign)).status,404);
 assert.equal((await request('accounts')).status,403);
 const channel=supportSockets(async(token,after)=>{
  const actor=await auth.authenticate(token),page=await read(actor.tenant_id,after);return {...page,actor_id:actor.id,scope:{tenant_id:actor.tenant_id,access:'tickets'}};
 },1);
 const server=http.createServer();server.on('upgrade',channel.upgrade);server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{channel.close();await new Promise(r=>server.close(r));});
 const ws=new WebSocket(`ws://127.0.0.1:${server.address().port}`),frames=[];ws.on('message',raw=>frames.push(JSON.parse(raw.toString())));await once(ws,'open');ws.send(JSON.stringify({type:'auth',token,after_seq:first.cursor}));
 const until=async predicate=>{const end=Date.now()+5000;while(!predicate()){assert.ok(Date.now()<end,JSON.stringify(frames));await new Promise(r=>setTimeout(r,20));}};
 await until(()=>frames.some(x=>x.type==='ticket.updated'));
 assert.ok(frames.filter(x=>x.type==='ticket.updated').every(x=>x.ticket_id===ticket.id&&x.scope.tenant_id==='one'));
 const seq=frames.find(x=>x.type==='ticket.updated').seq;
 await invoke('ticketReply',{text:'new message'},[ticket.id]);await until(()=>frames.some(x=>x.type==='ticket.updated'&&x.seq>seq));
 const closed=once(ws,'close');await db.query("UPDATE review_ticket_operators SET disabled=true");
 const [code]=await closed;assert.equal(code,4001);
 assert.equal((await request('tickets/'+ticket.id)).status,401);
 await assert.rejects(auth.authenticate(token),{code:'unauthorized'});
});
