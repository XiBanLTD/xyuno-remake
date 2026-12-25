import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { WorksFacade as WorksService } from '../../src/runtime/works.js';
import { ConversationsFacade as ConversationsService, idleConversation } from '../../src/runtime/conversations.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('conversation migration preserves creation, state, memories, saves, candidate and rollback semantics',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'conversation_migration');
 t.after(async()=>{await db.close();pg.close();});
 await db.migrate();
 const account=(await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,preferences) VALUES('alice','tenant','alice','{\"player\":{\"name\":\"玩家\"}}') RETURNING *")).rows[0];
 const other={id:'bob'};
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('bob','tenant','bob')");
 const assetCalls=[];
 const assets={privateAccess:async(...args)=>{assetCalls.push(['access',...args.slice(1)]);},references:async(...args)=>{assetCalls.push(['references',...args.slice(1)]);},grant:async(...args)=>{assetCalls.push(['grant',...args.slice(1)]);},resolve:async()=>({url:''})};
 const works=new WorksService(db,assets),service=new ConversationsService(db,works);
 const run=fn=>db.transaction(fn);
 const work=await run(c=>works.create(c,account,{kind:'character',name:'测试角色',content:{identity:'角色身份',opening:'开场白',variables:{trust:{type:'integer',default:1,min:0,max:10}}}}));
 let conversation;
 await t.test('create captures original work, player and initial state without changing source',async()=>{
  conversation=await run(c=>service.create(c,account,{work_id:work.id}));
  assert.ok(conversation.created_at instanceof Date);assert.ok(conversation.updated_at instanceof Date);assert.equal(conversation.next_seq,2);assert.equal(conversation.title,'测试角色');assert.equal(conversation.player_defaults.name,'玩家');
  const state=await run(c=>service.state(c,account,conversation.id,'GET',{}));assert.deepEqual(state.data,{variables:{trust:1}});
  const messages=await run(c=>service.messages(c,account,conversation.id,new URLSearchParams()));assert.equal(messages.items[0].content,'开场白');assert.equal(messages.next_after_seq,null);
  await assert.rejects(run(c=>service.detail(c,other,conversation.id)),{code:'not_found',status:404});
  assert.ok(assetCalls.some(row=>row[0]==='references'&&row[2]==='conversation'));
 });
 await t.test('appearance has an independent revision and atomically changes its asset grant',async()=>{
  const appearance=await run(c=>service.appearance(c,account,conversation.id,{revision:0,update_notice:{disabled:false,dismissed:''}}));
  assert.equal(appearance.appearance_revision,1);assert.equal((await run(c=>service.detail(c,account,conversation.id))).revision,0);
  await assert.rejects(run(c=>service.appearance(c,account,conversation.id,{revision:0,background_asset_id:null})),{code:'revision_conflict'});
 });
 await t.test('busy generation blocks mutations while pending automatic closure keeps original exemption',async()=>{
  await db.query("INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status,source_revision) VALUES('job-busy','alice',$1,'busy-request','turn','fingerprint','{}','pending',0)",[conversation.id]);
  await assert.rejects(run(c=>idleConversation(c,account,conversation.id)),{code:'conversation_busy'});
  await db.query("UPDATE generation_jobs SET kind='close',input='{\"automatic\":true}' WHERE id='job-busy'");
  assert.equal((await run(c=>idleConversation(c,account,conversation.id))).id,conversation.id);
  await db.query("UPDATE generation_jobs SET status='running' WHERE id='job-busy'");
  await assert.rejects(run(c=>idleConversation(c,account,conversation.id)),{code:'conversation_busy'});
  assert.equal((await run(c=>idleConversation(c,account,conversation.id,{queueBehindAutomatic:true}))).id,conversation.id);
  await db.query("DELETE FROM generation_jobs WHERE id='job-busy'");
 });
 let memory;
 await t.test('memory ownership/source validation and failed updates retain atomic revisions',async()=>{
  await assert.rejects(run(c=>service.memory(c,account,conversation.id,null,'POST',{text:'记忆',source_message_ids:['foreign']})),{code:'invalid_sources'});
  memory=await run(c=>service.memory(c,account,conversation.id,null,'POST',{text:'重要记忆'}));assert.equal(memory.conversation_revision,1);
  const changed=await run(c=>service.memory(c,account,conversation.id,memory.id,'PATCH',{revision:0,text:'新的记忆'}));assert.equal(changed.revision,1);assert.equal(changed.conversation_revision,2);
  await assert.rejects(run(c=>service.memory(c,account,conversation.id,memory.id,'PATCH',{revision:0,text:'冲突'})),{code:'revision_conflict'});
 });
 await t.test('state validates gameplay variables and strips no caller fields',async()=>{
  await assert.rejects(run(c=>service.state(c,account,conversation.id,'PATCH',{revision:0,data:{variables:{trust:99}}})),{code:'invalid_variable_value'});
  const state=await run(c=>service.state(c,account,conversation.id,'PATCH',{revision:0,data:{variables:{trust:3},notes:'剧情进度',custom:{kept:true},todos:[{id:'todo',text:'待办',done:false}]}}));
  assert.ok(state.saved_at instanceof Date);assert.equal(state.revision,1);assert.equal(state.conversation_revision,3);assert.equal(state.data.custom.kept,true);
 });
 let saved;
 await t.test('save and restore keep saved branch state and do not replay memory notices',async()=>{
  saved=await run(c=>service.save(c,account,conversation.id,{revision:3,name:'分支存档'}));
  assert.ok(saved.created_at instanceof Date);
  const list=await run(c=>service.listSaves(c,account,conversation.id));assert.equal(list.total,1);assert.equal(list.items[0].id,saved.id);
  await run(c=>service.state(c,account,conversation.id,'PATCH',{revision:1,data:{variables:{trust:7},inner_os:'展示专用'}}));
  const restored=await run(c=>service.restore(c,account,conversation.id,saved.id,{revision:4}));assert.equal(restored.revision,5);
  const state=await run(c=>service.state(c,account,conversation.id,'GET',{}));assert.equal(state.data.variables.trust,3);assert.equal(state.data.inner_os,undefined);
 });
 await t.test('candidate selection restores candidate gameplay state and preserves pre-anchor summary',async()=>{
  await db.query("INSERT INTO messages(id,conversation_id,seq,role,content,state_snapshot,request_id) VALUES('user-turn',$1,2,'user','你好','{}','turn-request'),('assistant-turn',$1,3,'assistant','旧回复','{\"variables\":{\"trust\":4}}','turn-request')",[conversation.id]);
  await db.query('UPDATE conversations SET next_seq=4 WHERE id=$1',[conversation.id]);
  await db.query("INSERT INTO message_candidates(id,conversation_id,anchor_message_id,content,state_snapshot,source_revision) VALUES('candidate',$1,'user-turn','新回复','{\"variables\":{\"trust\":6},\"inner_os\":\"仅展示\"}',5)",[conversation.id]);
  await db.query("INSERT INTO conversation_summaries(conversation_id,text,covered_through_seq,source_revision) VALUES($1,'旧摘要',1,5)",[conversation.id]);
  const result=await run(c=>service.selectCandidate(c,account,conversation.id,'candidate',{revision:5}));assert.equal(result.revision,6);assert.equal(result.message.text,'新回复');
  const state=await run(c=>service.state(c,account,conversation.id,'GET',{}));assert.equal(state.data.variables.trust,6);assert.equal(state.data.inner_os,undefined);
  const view=await run(c=>service.view(c,account,conversation.id,true));assert.equal(view.summary.text,'旧摘要');assert.equal(view.messages.items.at(-1).inner_os,'仅展示');assert.equal(view.candidates.items.length,1);
  await assert.rejects(run(c=>service.selectCandidate(c,account,conversation.id,'missing',{revision:6})),{code:'not_found'});
 });
 await t.test('rollback restores previous snapshot and invalidates only overlapping summary',async()=>{
  const result=await run(c=>service.rollback(c,account,conversation.id,{revision:6,message_id:'user-turn'}));assert.equal(result.revision,7);
  const state=await run(c=>service.state(c,account,conversation.id,'GET',{}));assert.equal(state.data.variables.trust,1);
  const view=await run(c=>service.view(c,account,conversation.id));assert.equal(view.messages.items.length,1);assert.equal(view.summary.text,'旧摘要');
 });
 await t.test('work settings apply keeps session policy and increments the original revision',async()=>{
  await run(c=>works.update(c,account,work.id,{revision:0,name:'新版角色'}));
  const preview=await run(c=>service.workPreview(c,account,conversation.id));assert.equal(preview.changed,true);
  await assert.rejects(run(c=>service.patch(c,account,conversation.id,{revision:7,apply_work:true,work_fingerprint:'wrong'})),{code:'work_preview_changed'});
  const updated=await run(c=>service.patch(c,account,conversation.id,{revision:7,apply_work:true,work_fingerprint:preview.fingerprint}));assert.equal(updated.revision,8);assert.equal(updated.work_snapshot.name,'新版角色');
 });
 await t.test('deletion removes save and conversation references in the same transaction',async()=>{
  const deleted=await run(c=>service.deleteSave(c,account,conversation.id,saved.id,{revision:8}));assert.equal(deleted.conversation_revision,9);
  await run(c=>service.remove(c,account,conversation.id,{revision:9}));
  await assert.rejects(run(c=>service.detail(c,account,conversation.id)),{code:'not_found'});
  assert.equal((await db.query('SELECT count(*)::int n FROM messages WHERE conversation_id=$1',[conversation.id])).rows[0].n,0);
 });
});

test('conversation read/share APIs keep idempotency, ownership, ordering, revocation and safety checks',async t=>{
 const {conversationProduct}=await import('../../src/runtime/conversations-product.js');
 const pg=temporaryPostgres(),db=new Database(pg.config,'conversation_share_migration');
 t.after(async()=>{await db.close();pg.close();});await db.migrate();
 const account={id:'author'},reader={id:'reader'};
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('author','tenant','author'),('reader','tenant','reader')");
 await db.query("INSERT INTO conversations(id,account_id,title,kind,work_snapshot,persona_snapshot,configuration_id) VALUES('conversation','author','标题','character','{\"kind\":\"character\",\"name\":\"角色\",\"content\":{}}','{}','')");
 await db.query("INSERT INTO messages(id,conversation_id,seq,role,content) VALUES('m1','conversation',1,'user','第一条'),('m2','conversation',2,'assistant','第二条')");
 let youth=false,blocked=false;const calls=[];
 const product={account:async(c,id)=>{calls.push(['account',id]);},enforce:async(a,o)=>{calls.push(['enforce',a.id,o.kind]);return{youth_enabled:youth};},blocked:async(c,a,b)=>{calls.push(['blocked',a,b]);return blocked;}};
 const call=(method,path,body={},requestId='request-default',actor=account)=>conversationProduct({db,product,account:actor,method,path,body,requestId});
 assert.equal(await call('GET','/unrelated'),undefined);
 const read=await call('POST','/conversations/conversation/read',{message_id:'m2'},'read-latest');assert.equal(read.through_seq,2);
 assert.equal((await call('POST','/conversations/conversation/read',{message_id:'m1'},'read-older')).through_seq,2);
 const share=await call('POST','/conversations/conversation/shares',{message_ids:['m2','m1']},'share-create');
 assert.equal((await call('POST','/conversations/conversation/shares',{message_ids:['m2','m1']},'share-create')).id,share.id);
 const list=await call('GET','/conversations/conversation/shares');assert.equal(list.items.length,1);assert.ok(list.items[0].created_at instanceof Date);
 const opened=await call('GET',`/shares/${share.id}`,{},undefined,reader);assert.deepEqual(opened.messages.map(m=>m.text),['第一条','第二条']);assert.equal(opened.owned,false);
 await assert.rejects(call('DELETE',`/shares/${share.id}`,{},'share-not-owner',reader),{code:'not_found',status:404});
 youth=true;await assert.rejects(call('GET',`/shares/${share.id}`,{},undefined,reader),{code:'not_found'});youth=false;
 blocked=true;await assert.rejects(call('GET',`/shares/${share.id}`,{},undefined,reader),{code:'not_found'});blocked=false;
 await assert.rejects(call('POST','/conversations/conversation/shares',{message_ids:['m1','m1']},'share-duplicates'),{code:'invalid_messages'});
 await assert.rejects(call('POST','/conversations/conversation/shares',{message_ids:['m1','missing']},'share-missing'),{code:'invalid_messages',status:404});
 await assert.rejects(call('GET','/conversations/conversation/read'),{code:'method_not_allowed',status:405});
 assert.equal((await call('DELETE',`/shares/${share.id}`,{},'share-withdraw')).deleted,true);
 await assert.rejects(call('GET',`/shares/${share.id}`,{},undefined,reader),{code:'not_found'});
 assert.ok(calls.some(c=>c[0]==='enforce'&&c[2]==='publish'));
});
