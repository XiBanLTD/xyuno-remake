import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {LegacyProductCore} from '../../src/runtime/product-core.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
// product v19 (PG13): the page queries of the growing collections read these indexes instead of scanning the table.
test('growing collections have the indexes their page queries use',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'growing_collection_indexes');
 t.after(async()=>{await db.close();pg.close();});await db.migrate();
 await new LegacyProductCore(db,'growing_collection_indexes').migrate();
 const definitions=async table=>new Map((await db.query("SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='growing_collection_indexes' AND tablename=$1",[table])).rows.map(row=>[row.indexname,row.indexdef]));
 await t.test('index definitions',async()=>{
  assert.match((await definitions('product_ticket_messages')).get('product_ticket_messages_page'),/USING btree \(ticket_id, created_at, id\)$/);
  assert.match((await definitions('message_candidates')).get('message_candidates_page'),/USING btree \(conversation_id, created_at, id\)$/);
  assert.match((await definitions('conversation_shares')).get('conversation_shares_page'),/USING btree \(account_id, conversation_id, created_at DESC, id DESC\)$/);
  assert.match((await definitions('account_profiles')).get('account_profiles_owner'),/USING btree \(account_id, id\)$/);
  assert.ok((await definitions('product_ticket_messages')).has('product_ticket_messages_ticket'),'the (ticket_id) index stays');
  assert.ok((await definitions('message_candidates')).has('message_candidates_anchor'),'the anchor index stays');
 });
 await t.test('the page queries read the new indexes',async()=>{
  const plan=async sql=>db.transaction(async c=>{
   await c.query('SET LOCAL enable_seqscan=off');
   return (await c.query('EXPLAIN (COSTS OFF) '+sql)).rows.map(row=>row['QUERY PLAN']).join('\n');
  });
  assert.match(await plan("SELECT * FROM product_ticket_messages WHERE ticket_id='t' ORDER BY created_at DESC,id DESC LIMIT 101"),/product_ticket_messages_page/);
  assert.match(await plan("SELECT * FROM message_candidates WHERE conversation_id='c' ORDER BY created_at DESC,id DESC LIMIT 101"),/message_candidates_page/);
  assert.match(await plan("SELECT id,title,created_at FROM conversation_shares WHERE account_id='a' AND conversation_id='c' AND active ORDER BY created_at DESC,id DESC LIMIT 101"),/conversation_shares_page/);
  assert.match(await plan("SELECT * FROM account_profiles WHERE account_id='a' AND status<>'deleted' AND id>'f' ORDER BY id LIMIT 201"),/account_profiles_owner/);
 });
});
