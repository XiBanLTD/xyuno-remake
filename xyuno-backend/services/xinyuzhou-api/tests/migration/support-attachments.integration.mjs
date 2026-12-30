import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
// Batch 4 (G4): an attachment is read through the message that carries it, and a ticket message can say where it was written.
const asset=n=>'asset_'+String(n).padStart(8,'0')+'-0000-0000-0000-000000000000';
async function setup(t,schema){
 const f=await adminFixture(t,{schema});
 for(const id of ['p1','p2'])await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,'tenant',$2,'{}')",[id,'dev-'+id]);
 // A stand-in for the asset service: it grants support references and signs object keys. The data underneath is real.
 f.product.works={assets:{async references(client,account,kind,resource,_content,{additionalIds=[]}={}){
  for(const id of additionalIds){
   const row=(await client.query('SELECT account_id FROM assets WHERE id=$1',[id])).rows[0];
   if(!row||row.account_id!==account.id)throw Object.assign(new Error('asset'),{code:'asset_not_found'});
   await client.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",[id,account.id,kind,resource]);
  }
 },storage:{async sign(key){return 'https://objects.invalid/'+key;}}}};
 for(const [n,owner] of [[1,'p1'],[2,'p1'],[3,'p2']])await f.db.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES($1,$2,$3,'ready',64,32,1000)",[asset(n),owner,'objects/'+n+'.webp']);
 const account=id=>({id,tenant_id:'tenant',upstream_user_id:'dev-'+id,display:{name:id},grants:['chat:text','history:read'],credential:'x'});
 let n=0;
 const play=(id,method,path,body={})=>f.product.handle({account:account(id),method,path:'/api/v1'+path.split('?')[0],url:new URL('http://local/api/v1'+path),body,requestId:method==='GET'?undefined:'support-req-'+(++n)});
 return {...f,play};
}
test('an attachment is read through its own message, and through nothing else',async t=>{
 const f=await setup(t,'support_attachments');
 const first=await f.play('p1','POST','/support/tickets',{subject:'问题',text:'见图',attachments:[asset(1)]});
 const reply=await f.play('p1','POST','/support/tickets/'+first.id+'/messages',{text:'补充',attachments:[asset(2)]});
 const detail=await f.play('p1','GET','/support/tickets/'+first.id);
 const firstMessage=detail.messages.find(m=>m.attachments.includes(asset(1))),replyMessage=detail.messages.find(m=>m.id===reply.id);
 const read=(who,id,ticket,message)=>f.play(who,'GET',`/support/attachments/${id}?`+new URLSearchParams({...(ticket?{ticket_id:ticket}:{}),...(message?{message_id:message}:{})}));
 const refused=async(who,id,ticket,message,why)=>await assert.rejects(read(who,id,ticket,message),{code:'not_found'},why);
 await t.test('the owner reads it with the ticket and the message that name it',async()=>{
  const got=await read('p1',asset(1),first.id,firstMessage.id);
  assert.deepEqual([got.id,got.url.startsWith('https://objects.invalid/objects/1.webp'),got.width,got.height,typeof got.expires_at],[asset(1),true,64,32,'number']);
  assert.equal((await read('p1',asset(2),first.id,replyMessage.id)).id,asset(2));
 });
 await t.test('every other way in is the same refusal',async()=>{
  await refused('p1',asset(1),null,null,'no ticket or message');
  await refused('p1',asset(1),first.id,null,'no message');
  await refused('p1',asset(1),null,firstMessage.id,'no ticket');
  await refused('p1',asset(2),first.id,firstMessage.id,'the asset of another message of the same ticket');
  await refused('p1',asset(1),first.id,replyMessage.id,'the message that does not carry it');
  await refused('p1',asset(3),first.id,firstMessage.id,'an asset of someone else');
  await refused('p1','nope',first.id,firstMessage.id,'not an asset id');
  await refused('p2',asset(1),first.id,firstMessage.id,'another account, though it knows every id');
  await refused('p1',asset(1),first.id+'x',firstMessage.id,'a ticket that is not there');
  await f.db.query("DELETE FROM asset_references WHERE asset_id=$1 AND kind='support'",[asset(1)]);
  await refused('p1',asset(1),first.id,firstMessage.id,'a message whose reference is gone');
  await f.db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES($1,'p1','support',$2)",[asset(1),replyMessage.id]);
  await refused('p1',asset(1),first.id,firstMessage.id,'a reference that belongs to another message');
  await f.db.query("UPDATE assets SET status='deleting' WHERE id=$1",[asset(2)]);
  await refused('p1',asset(2),first.id,replyMessage.id,'an asset being deleted');
 });
 await t.test('a message cannot cite an asset of someone else, and the attachment list is bounded',async()=>{
  await assert.rejects(f.play('p1','POST','/support/tickets',{subject:'x',text:'y',attachments:[asset(3)]}),/./);
  await assert.rejects(f.play('p1','POST','/support/tickets',{subject:'x',text:'y',attachments:Array.from({length:7},(_,i)=>asset(i+10))}),{code:'invalid_attachments'});
 });
});
test('a ticket message keeps where it was written, in small scalar pieces',async t=>{
 const f=await setup(t,'support_context');
 const diagnostics={app:'player-web',build:'2026-12-30',online:true,online_since:null,errors:3,recent:['a','b']};
 const ticket=await f.play('p1','POST','/support/tickets',{subject:'卡住',text:'打不开',page:'/#/chat/c1',viewport:'390x844',diagnostics});
 const reply=await f.play('p1','POST','/support/tickets/'+ticket.id+'/messages',{text:'还是不行',page:'/#/wallet'});
 const detail=await f.play('p1','GET','/support/tickets/'+ticket.id);
 const byId=Object.fromEntries(detail.messages.map(m=>[m.id,m]));
 assert.deepEqual(Object.values(byId).map(m=>m.context).filter(Boolean).length,2);
 assert.deepEqual(detail.messages.find(m=>m.text==='打不开').context,{page:'/#/chat/c1',viewport:'390x844',diagnostics});
 assert.deepEqual(byId[reply.id].context,{page:'/#/wallet'});
 const plain=await f.play('p1','POST','/support/tickets',{subject:'无上下文',text:'x'});
 assert.equal((await f.play('p1','GET','/support/tickets/'+plain.id)).messages[0].context,null);
 const bad=[{diagnostics:'x'},{diagnostics:[1]},{diagnostics:{nested:{a:1}}},{diagnostics:{'bad key':1}},{diagnostics:{long:'x'.repeat(201)}},{diagnostics:{list:Array.from({length:21},()=>1)}},
  {diagnostics:Object.fromEntries(Array.from({length:31},(_,i)=>['k'+i,i]))},{page:'x'.repeat(301)},{viewport:'x'.repeat(41)},{page:5}];
 for(const extra of bad)await assert.rejects(f.play('p1','POST','/support/tickets',{subject:'x',text:'y',...extra}),/./,JSON.stringify(extra).slice(0,60));
 await assert.rejects(f.play('p1','POST','/support/tickets',{subject:'x',text:'y',conversation_id:'c'}),{code:'unknown_field'},'what v1 has no home for is still refused');
 await assert.rejects(f.play('p1','POST','/support/tickets',{subject:'x',text:'y',charge_entry_id:'c'}),{code:'unknown_field'});
 const operator=await f.call('/tickets/'+ticket.id);
 assert.equal(operator.messages.find(m=>m.text==='打不开').context.viewport,'390x844','an operator reads it with the message');
});
test('product v27 adds the context column to a populated v26 schema without touching a message',async t=>{
 const f=await setup(t,'support_context_up');
 const versions=componentMigrations('product',f.db.schema);
 const other=new Database(f.db.pool.options,'support_context_old');
 t.after(()=>other.close());
 await other.migrate();
 await other.transaction(c=>applyMigrations(c,other.schema,versions.slice(0,26)));
 await other.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a','t','u','{}')");
 await other.query("INSERT INTO product_tickets(id,account_id,subject) VALUES('t1','a','旧')");
 await other.query("INSERT INTO product_ticket_messages(id,ticket_id,author_id,author_role,text) VALUES('m1','t1','a','user','旧消息')");
 await assert.rejects(other.query('SELECT context FROM product_ticket_messages'),/context/);
 const before=(await other.query('SELECT id,ticket_id,author_id,author_role,text,attachments,created_at FROM product_ticket_messages')).rows;
 await other.transaction(c=>applyMigrations(c,other.schema,versions));
 assert.deepEqual((await other.query('SELECT id,ticket_id,author_id,author_role,text,attachments,created_at FROM product_ticket_messages')).rows,before);
 assert.equal((await other.query('SELECT context FROM product_ticket_messages')).rows[0].context,null);
 await assert.rejects(other.query("UPDATE product_ticket_messages SET context='[1]'"),/context_check/);
 await other.transaction(c=>applyMigrations(c,other.schema,versions));
});
