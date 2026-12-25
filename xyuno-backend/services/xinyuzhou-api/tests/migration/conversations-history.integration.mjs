import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {contextHistory,inspectHistory,HISTORY_BATCH} from '../../src/runtime/context-history.js';
import {assemble} from '../../src/api/context/legacy.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';

test('context history batches retain complete active rows and exact accounting across summary boundaries',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'history_migration');t.after(async()=>{await db.close();pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('author','tenant','author')");
 const conversation=(await db.query("INSERT INTO conversations(id,account_id,title,kind,work_snapshot,persona_snapshot,configuration_id) VALUES('history','author','history','character','{\"kind\":\"character\",\"name\":\"角色\",\"content\":{}}','{}','') RETURNING *")).rows[0];
 await db.query("INSERT INTO messages(id,conversation_id,seq,role,content) SELECT 'msg-'||i,'history',i,CASE WHEN i%2=1 THEN 'user' ELSE 'assistant' END,'内容-'||i FROM generate_series(1,405) i");
 await db.query("UPDATE messages SET active=false WHERE seq=202");
 await t.test('batch boundaries exclude summary and before sequence without dropping rows',async()=>{
  const first=await contextHistory(db,conversation,null);assert.equal(first.messages.length,HISTORY_BATCH);assert.equal(first.hasMore,true);assert.equal(first.messages[0].id,'msg-1');assert.ok(first.messages[0].created_at instanceof Date);assert.equal(first.messages[0].conversation_id,'history');
  const second=await contextHistory(db,conversation,{covered_through_seq:200},403);assert.equal(second.messages.length,200);assert.equal(second.messages.at(-1).seq,401);assert.equal(second.hasMore,true);
  const third=await contextHistory(db,conversation,{covered_through_seq:401},403);assert.deepEqual(third.messages.map(m=>m.seq),[402]);assert.equal(third.hasMore,false);
 });
 await t.test('unlimited and recent-window scans retain full counts and legacy wire estimation',async()=>{
  const messages=(await db.query("SELECT * FROM messages WHERE conversation_id='history' AND active AND seq>4 ORDER BY seq")).rows;
  const data={conversation,summary:{text:'摘要',covered_through_seq:4},profile:[],memories:[],state:{},applicationCharacters:20,unit:'estimated_tokens',measure:value=>Math.ceil(value.length/2)};
  const full=assemble({...data,messages,forSummary:true});const inspected=await inspectHistory(db,data);
  assert.equal(inspected.count,full.effective.length);assert.equal(inspected.context.unsummarizedCount,full.effective.length);assert.equal(inspected.context.summaryCharacters,full.summaryCharacters);const {wire:fullWire,...fullAccounting}=full.accounting,{wire:scanWire,...scanAccounting}=inspected.context.accounting;assert.deepEqual(scanAccounting,fullAccounting);assert.equal(scanWire,20724);assert.equal(fullWire,20574); // Legacy batched rounding of serialized messages is intentionally retained.
  const windowed={...conversation,work_snapshot:{...conversation.work_snapshot,context_policy:{recentMessages:10}}};
  const answer=assemble({...data,conversation:windowed,messages});const window=await inspectHistory(db,{...data,conversation:windowed});
  assert.equal(window.count,answer.effective.length);assert.equal(window.context.unsummarizedCount,full.effective.length);assert.equal(window.context.summaryCharacters,full.summaryCharacters);assert.deepEqual(window.context.effective,answer.effective);
 });
});
