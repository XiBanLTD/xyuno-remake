import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { AccountsService } from '../../src/business/accounts/service.js';
import { directoryPreferences, selectedDrafts } from '../../src/business/accounts/workspace-directory.js';
import { PgAccountsRepository } from '../../src/data/repositories/accounts.js';
import { PgResourcesRepository } from '../../src/data/repositories/resources.js';

// Always creates an isolated Unix-socket cluster; never reads a service .env.
test('workspace draft deltas preserve unloaded drafts, revision locks serialize updates and invalid deltas roll back', async t => {
 const postgres = temporaryPostgres(), db = new Database(postgres.config, 'directory_drafts');
 t.after(async () => { await db.close(); postgres.close(); }); await db.migrate();
 const preferences = { theme: 'dark', library: { drafts: { 'role:a': { name: 'A', identity: 'card', opening: 'full body' }, 'role:b': { name: 'B', opening: 'unloaded body' }, favorite: true } } };
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,preferences) VALUES('alice','t','alice',$1),('bob','t','bob','{}')", [JSON.stringify(preferences)]);
 const get = async () => (await db.query("SELECT preferences,revision FROM accounts WHERE id='alice'")).rows[0];
 const original = await get();
 const mutate = body => db.transaction(c => new AccountsService(new PgAccountsRepository(c)).preferences('alice', body));
 const delta = { revision: original.revision, preferences: { theme: 'light', library: {} }, draft_changes: { set: { 'role:a': { name: 'Changed', opening: 'new body' } }, remove: ['favorite'] } };
 const [first, second] = await Promise.allSettled([mutate(delta), mutate(delta)]);
 assert.equal([first,second].filter(x=>x.status==='fulfilled').length,1);
 const conflict = [first,second].find(x=>x.status==='rejected'); assert.equal(conflict.reason.code,'revision_conflict');
 const saved = await get(); assert.equal(saved.revision, original.revision+1);
 assert.equal(saved.preferences.library.drafts['role:b'].opening,'unloaded body'); assert.equal(saved.preferences.library.drafts.favorite,undefined);
 const result=[first,second].find(x=>x.status==='fulfilled').value;
 assert.equal(result.preferences.library.drafts['role:a'].directory,true); assert.equal(result.preferences.library.drafts['role:a'].opening,undefined);
 assert.deepEqual(selectedDrafts(saved.preferences,saved.revision,['role:b','missing','role:b']),{revision:saved.revision,drafts:{'role:b':preferences.library.drafts['role:b']}});
 for (const draft_changes of [{set:{'role:a':{directory:true}},remove:[]},{set:{},remove:[1]},{set:{},remove:[],extra:true}]) {
  await assert.rejects(mutate({...delta,revision:saved.revision,draft_changes})); assert.deepEqual(await get(),saved);
 }
 await assert.rejects(mutate({...delta,revision:saved.revision,preferences:{library:{drafts:{}}}}),{code:'invalid_drafts'});
 await assert.rejects(mutate({...delta,revision:saved.revision,phone:'bad'}),{code:'invalid_phone'}); assert.deepEqual(await get(),saved);
 const full=await mutate({revision:saved.revision,preferences}); assert.deepEqual(full.preferences,preferences);
 assert.throws(()=>selectedDrafts(preferences,0,[]),{code:'invalid_drafts'});
 assert.throws(()=>selectedDrafts(preferences,0,Array(33).fill('x')),{code:'invalid_drafts'});
 assert.equal(directoryPreferences(preferences).library.drafts.favorite,true);
 assert.deepEqual((await db.query("SELECT preferences FROM accounts WHERE id='bob'")).rows[0].preferences,{});
});

test('directory SQL returns card fields and one recent message without full snapshots, summaries or task results', async t => {
 const postgres=temporaryPostgres(),db=new Database(postgres.config,'directory_lists');
 t.after(async()=>{await db.close();postgres.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('alice','t','alice'),('bob','t','bob')");
 const content={identity:'card',opening:'heavy',chapters:[{text:'heavy'}],tags:['tag'],pureChat:true};
 await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('a','alice','character','A',$1),('b','alice','story','B',$1),('c','bob','character','C',$1)",[JSON.stringify(content)]);
 await db.query("INSERT INTO conversations(id,account_id,work_id,kind,title,work_snapshot) VALUES('conv','alice','a','character','Title',$1)",[JSON.stringify({id:'a',name:'A',content})]);
 await db.query("INSERT INTO messages(id,conversation_id,seq,role,content) VALUES('m1','conv',1,'user','old'),('m2','conv',2,'assistant','new')");
 await db.transaction(async c=>{
  const repo=new PgResourcesRepository(c);
  const works=await repo.directoryList('works','alice','',2,'character');assert.equal(works.length,1);assert.equal(works[0].directory,true);assert.deepEqual(works[0].content,{identity:'card',tags:['tag']});
  assert.equal((await repo.directoryList('works','alice','a',3,null))[0].id,'b');
  const [conv]=await repo.directoryList('conversations','alice','',2);assert.equal(conv.directory,true);assert.equal(conv.summary,null);assert.equal(conv.recent_messages.length,1);assert.equal(conv.recent_messages[0].content,'new');assert.equal(conv.work_snapshot.content.opening,undefined);assert.equal(conv.work_snapshot.content.pureChat,true);assert.equal(conv.unread,true);
  assert.deepEqual(await repo.directoryList('conversations','bob','',2),[]);
 });
});
