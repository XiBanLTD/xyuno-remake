import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { LegacyProductCore } from '../../src/runtime/product-core.js';
import { creatorSupportMethods } from '../../src/runtime/product-operations.js';
import { mutation } from '../../src/runtime/transactions.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('creator, support and deactivation retain snapshots, references, locks and atomic cleanup',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'operation_migration');t.after(async()=>{await db.close();pg.close();});await db.migrate();
 const core=new LegacyProductCore(db,'fixture_operation_events');await core.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a','tenant','a','{\"name\":\"作者\"}'),('b','tenant','b','{}')");
 const account={id:'a',tenant_id:'tenant'},refs=[];
 const host={db,events:{channel:'fixture_operation_events'},thread:async()=>{},works:{publish:async()=>{throw Error('unused publication fixture');},assets:{references:async(c,owner,kind,id,content,options)=>{refs.push({kind,id,options});for(const assetId of options?.additionalIds||[])await c.query('INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES($1,$2,$3,$4)',[assetId,owner.id,kind,id]);}}}};
 const invoke=(method,key,body={},params=[],owner=account)=>db.transaction(c=>creatorSupportMethods[method].call(host,c,{account:owner,body,method:key,params,query:new URLSearchParams()}));
 await t.test('creator applications resubmit only from rejected state',async()=>{
  const pending=await invoke('creatorApplications','POST',{statement:'申请成为作者'});
  await assert.rejects(invoke('creatorApplications','POST',{statement:'重复'}),{code:'application_exists'});
  await db.query("UPDATE product_creators SET status='rejected' WHERE id=$1",[pending.id]);
  const repeated=await invoke('creatorApplications','POST',{statement:'再次申请'});assert.equal(repeated.id,pending.id);assert.equal(repeated.status,'pending');
 });
 await t.test('publication review replacement uses immutable cleaned snapshots and cancels the previous review',async()=>{
  await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('w','a','character','作品','{}')");
  await db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility) VALUES('p','a','w','character','作品','{}','private')");
  const submit=input=>db.transaction(c=>creatorSupportMethods.submitPublication.call(host,c,account,input));
  const input={publication_id:'p',work_id:'w',source_revision:2,requested_visibility:'public',snapshot:{kind:'character',name:'作品',content:{configurationId:'private-config',cover:'https://fixture/image?token=private',identity:'原设定'}}};
  const first=await submit(input);assert.equal(first.review_status,'pending');
  const stored=(await db.query('SELECT snapshot FROM product_reviews WHERE id=$1',[first.review_id])).rows[0].snapshot;
  assert.equal(stored.content.configurationId,undefined);assert.equal(stored.content.cover,undefined);assert.equal(stored.content.identity,'原设定');
  const second=await submit({...input,source_revision:3});assert.notEqual(second.review_id,first.review_id);
  assert.equal((await db.query('SELECT status FROM product_reviews WHERE id=$1',[first.review_id])).rows[0].status,'cancelled');
  assert.equal((await db.query("SELECT moderation_status FROM shared_works WHERE id='p'")).rows[0].moderation_status,'pending');
  assert.equal(refs.filter(r=>r.kind==='publication').length,2);
  await assert.rejects(submit({...input,requested_visibility:'private'}),{code:'invalid_visibility'});
 });
 await t.test('support writes roll back on bad attachments and preserve owner/closed checks',async()=>{
  await assert.rejects(invoke('tickets','POST',{subject:'问题',text:'说明',attachments:['not-asset']}),{code:'invalid_attachments'});
  assert.equal((await db.query('SELECT count(*)::int n FROM product_tickets')).rows[0].n,0);
  const ticket=await invoke('tickets','POST',{subject:'问题',text:'说明'});
  assert.equal((await invoke('ticketDetail','GET',{},[ticket.id])).messages.length,1);
  await assert.rejects(invoke('ticketDetail','GET',{},[ticket.id],{id:'b'}),{code:'not_found'});
  await invoke('ticketDetail','PATCH',{status:'closed'},[ticket.id]);
  await assert.rejects(invoke('ticketReply','POST',{text:'继续'},[ticket.id]),{code:'ticket_closed'});
  await invoke('ticketDetail','PATCH',{status:'open'},[ticket.id]);
  const message=await invoke('ticketReply','POST',{text:'继续'},[ticket.id]);assert.equal(message.author_role,'user');
  assert.equal((await invoke('ticketDetail','GET',{},[ticket.id])).messages.length,2);
 });
 await t.test('deactivation excludes automatic close jobs, rolls back busy rejection and replays after cleanup',async()=>{
  await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status) VALUES('busy','a','busy','turn','fixture','{}','pending')");
  await db.query("INSERT INTO account_contact_phones(account_id,phone) VALUES ('a','13800000000')");
  const deactivate=()=>mutation(db,account,'deactivate-once',{confirmation:'DELETE'},c=>creatorSupportMethods.deactivate.call(host,c,{account,body:{confirmation:'DELETE'}}));
  await assert.rejects(deactivate(),{code:'account_busy'});
  assert.equal((await db.query("SELECT product_status FROM accounts WHERE id='a'")).rows[0].product_status,'active');
  await db.query("DELETE FROM generation_jobs WHERE id='busy'");
  await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status) VALUES('automatic','a','automatic','close','fixture','{\"automatic\":true}','pending')");
  assert.equal((await db.query("SELECT phone FROM account_contact_phones WHERE account_id='a'")).rows[0].phone,'13800000000');
  const result=await deactivate();assert.equal(result.status,'deactivated');assert.deepEqual(await deactivate(),result);
  assert.equal((await db.query("SELECT count(*)::int n FROM generation_jobs WHERE account_id='a'")).rows[0].n,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM personal_works WHERE account_id='a'")).rows[0].n,0);
  assert.equal((await db.query("SELECT phone FROM account_contact_phones WHERE account_id='a'")).rowCount,0);
  const owner=(await db.query("SELECT * FROM accounts WHERE id='a'")).rows[0];assert.equal(owner.tenant_id,'tenant');assert.equal(owner.upstream_user_id,'a');assert.deepEqual(owner.display,{});
  assert.equal((await db.query("SELECT visibility FROM shared_works WHERE id='p'")).rows[0].visibility,'private');
  assert.equal((await db.query("SELECT count(*)::int n FROM product_operations WHERE action='account.private-data-deleted'")).rows[0].n,1);
 });
});
