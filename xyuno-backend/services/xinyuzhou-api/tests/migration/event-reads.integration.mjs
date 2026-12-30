import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
// Batch 4 (G2): notifications are read one by one as well as by category watermark, without being counted twice.
async function setup(t,schema){
 const f=await adminFixture(t,{schema});
 for(const id of ['a','b'])await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,'tenant',$2,'{}')",[id,'dev-'+id]);
 const account=id=>({id,tenant_id:'tenant',upstream_user_id:'dev-'+id,grants:['chat:text','history:read'],credential:'x'});
 let n=0;
 const call=(id,method,path,body={})=>f.product.handle({account:account(id),method,path:'/api/v1'+path.split('?')[0],url:new URL('http://local/api/v1'+path),body,requestId:method==='GET'?undefined:'read-req-'+(++n)});
 const event=async(who,kind,resource='r')=>Number((await f.db.query("INSERT INTO product_events(account_id,kind,resource_id,payload) VALUES($1,$2,$3,'{}') RETURNING seq",[who,kind,resource])).rows[0].seq);
 return {...f,call,event};
}
test('read-items marks only the account’s own events of the category, once',async t=>{
 const f=await setup(t,'event_reads');
 const like=await f.event('a','like'),second=await f.event('a','comment_like'),comment=await f.event('a','comment'),others=await f.event('b','like');
 const unread=async(who,category)=>(await f.call(who,'GET','/social/events?category='+category)).unread_count;
 assert.equal(await unread('a','like'),2,'a like of a comment belongs with likes');
 assert.deepEqual(await f.call('a','POST','/social/events/read-items',{seqs:[like,comment,others],category:'like'}),{read_count:1},'a comment, and an event of someone else, are not in the like category of this account');
 assert.equal(await unread('a','like'),1);
 assert.deepEqual(await f.call('a','POST','/social/events/read-items',{seqs:[like],category:'like'}),{read_count:0},'marking it again changes nothing');
 assert.equal(await unread('a','like'),1,'and the count does not drop twice');
 assert.equal(await f.count("SELECT count(*) n FROM product_event_reads WHERE account_id='a'"),1);
 assert.equal(await f.count("SELECT count(*) n FROM product_event_reads WHERE account_id='b'"),0);
 const page=await f.call('a','GET','/social/events?category=like');
 assert.deepEqual(page.items.map(i=>[i.seq,i.read_at]).sort(),[[String(second),false],[String(like),true]].sort());
 assert.equal(await unread('b','like'),1,'another account is untouched');
 await t.test('duplicates in one request count once, and the request is bounded and typed',async()=>{
  assert.deepEqual(await f.call('a','POST','/social/events/read-items',{seqs:[second,second,String(second)],category:'like'}),{read_count:1});
  await assert.rejects(f.call('a','POST','/social/events/read-items',{seqs:[],category:'like'}),{code:'invalid_items'});
  await assert.rejects(f.call('a','POST','/social/events/read-items',{seqs:Array.from({length:101},(_,i)=>i+1),category:'like'}),{code:'invalid_items'});
  await assert.rejects(f.call('a','POST','/social/events/read-items',{seqs:[0],category:'like'}),{code:'invalid_amount'});
  await assert.rejects(f.call('a','POST','/social/events/read-items',{seqs:[1],category:'all'}),{code:'invalid_field'});
  await assert.rejects(f.call('a','POST','/social/events/read-items',{seqs:[1],category:'like',x:1}),{code:'unknown_field'});
 });
 await t.test('a category watermark and a one-by-one mark do not add up: an event is read once however it was read',async()=>{
  const x=await f.event('b','comment','c1'),y=await f.event('b','comment','c2'),z=await f.event('b','comment','c3');
  await f.call('b','POST','/social/events/read-items',{seqs:[x],category:'comments'});
  assert.equal(await unread('b','comments'),2);
  assert.equal((await f.call('b','GET','/social/inbox?view=summary')).unread.comments,2);
  await f.call('b','POST','/social/events/read',{through_seq:y,category:'comments'});
  assert.equal(await unread('b','comments'),1,'x was marked and is also under the watermark; only z is unread');
  assert.deepEqual((await f.call('b','GET','/social/events?category=comments')).items.map(i=>i.read_at),[true,true,false]);
  assert.equal(z>y,true);
 });
});
test('the inbox summary reads no threads and carries the newest event sequence',async t=>{
 const f=await setup(t,'event_reads_summary');
 const last=await f.event('a','follow');await f.event('a','system_notice','n1');
 const newest=await f.event('a','like');
 const summary=await f.call('a','GET','/social/inbox?view=summary');
 assert.deepEqual(Object.keys(summary).sort(),['event_cursor','unread']);
 assert.equal(summary.event_cursor,String(newest));
 assert.deepEqual(summary.unread,{likes:1,like:1,collection:0,collection_follow:1,system:1,comments:0,follows:1});
 const full=await f.call('a','GET','/social/inbox');
 assert.deepEqual(Object.keys(full).sort(),['threads','unread']);
 assert.deepEqual(full.unread,summary.unread);
 await assert.rejects(f.call('a','GET','/social/inbox?view=all'),{code:'invalid_field'});
 assert.equal(last<newest,true);
 assert.equal((await f.call('b','GET','/social/inbox?view=summary')).event_cursor,'0','an account with no events has cursor 0');
});
test('an active heartbeat that asks for it carries the newest event sequence, and no other does',async t=>{
 const f=await setup(t,'event_reads_hint');
 const newest=await f.event('a','like');
 const beat=(query,active=true,sequence=1)=>f.call('a','POST','/account/activity'+query,{visit_id:'visit-12345678',sequence,active_ms:1000,active});
 assert.equal((await beat('?social_hint=1')).event_cursor,String(newest));
 assert.equal('event_cursor' in await beat('',true,2),false,'the default answer is unchanged');
 assert.equal('event_cursor' in await beat('?social_hint=1',false,3),false,'an idle page does not poll');
});
test('product v24 upgrades a populated v23 schema without touching an event or a receipt',async t=>{
 const f=await setup(t,'event_reads_up');
 const versions=componentMigrations('product',f.db.schema);
 const other=new Database(f.db.pool.options,'event_reads_old');
 t.after(()=>other.close());
 await other.migrate();
 await other.transaction(c=>applyMigrations(c,other.schema,versions.slice(0,23)));
 await other.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a','t','u','{}')");
 await other.query("INSERT INTO product_events(account_id,kind,resource_id,payload) VALUES('a','like','r1','{}'),('a','system_notice','n','{}')");
 await other.query("INSERT INTO product_event_receipts(account_id,through_seq,category) VALUES('a',1,'likes')");
 const before=async()=>[(await other.query('SELECT seq,account_id,kind,resource_id,payload,created_at FROM product_events ORDER BY seq')).rows,(await other.query('SELECT * FROM product_event_receipts')).rows];
 const snapshot=await before();
 await other.transaction(c=>applyMigrations(c,other.schema,versions));
 assert.deepEqual(await before(),snapshot);
 assert.equal((await other.query('SELECT count(*)::int n FROM product_event_reads')).rows[0].n,0);
 await other.query("INSERT INTO product_event_reads(account_id,seq) SELECT account_id,seq FROM product_events WHERE kind='system_notice'");
 await other.query("DELETE FROM product_events WHERE kind='system_notice'");
 assert.equal((await other.query('SELECT count(*)::int n FROM product_event_reads')).rows[0].n,0,'a one-by-one mark goes with its event');
 await other.transaction(c=>applyMigrations(c,other.schema,versions));
});
