import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
// billing v5 (PG3 follow-up): the ledger listing is WHERE tenant_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT n. Only the unique
// (tenant_id, user_id, operation_id) index existed, so a user with a long history and no recent entries made the planner walk the primary key
// backwards. billing.entries(tenant_id, user_id, id) serves the query in order.
const listing="EXPLAIN (COSTS OFF) SELECT to_jsonb(e) value FROM bill_entries.entries e WHERE tenant_id='t' AND user_id='stale' AND id<$1::bigint ORDER BY id DESC LIMIT 20";
test('billing.entries has an index led by (tenant_id, user_id, id) and the ledger listing uses it',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'billing_entries_index');
 t.after(async()=>{await db.close();pg.close();});
 await db.query('CREATE SCHEMA bill_entries');
 const versions=componentMigrations('billing','bill_entries');
 assert.ok(versions.length>=5,'v5 adds the index; later appended versions do not change it');
 await db.transaction(c=>applyMigrations(c,'bill_entries',versions.slice(0,4)));
 await t.test('upgrade from v4 keeps existing entries and adds the index; a repeated run changes nothing',async()=>{
  assert.equal((await db.query("SELECT count(*)::int n FROM pg_indexes WHERE schemaname='bill_entries' AND tablename='entries' AND indexname='entries_user_page'")).rows[0].n,0);
  await db.query(`INSERT INTO bill_entries.wallets(tenant_id,user_id) VALUES('t','stale'),('t','busy');
   INSERT INTO bill_entries.entries(tenant_id,user_id,operation_id,kind,amount,reason)
    SELECT 't','stale','old-'||g,'adjustment',1,'seed' FROM generate_series(1,200) g;
   INSERT INTO bill_entries.entries(tenant_id,user_id,operation_id,kind,amount,reason)
    SELECT 't','busy','new-'||g,'adjustment',1,'seed' FROM generate_series(1,20000) g;`);
  const before=(await db.query('SELECT count(*)::int n,max(id)::text last FROM bill_entries.entries')).rows;
  await db.transaction(c=>applyMigrations(c,'bill_entries',versions));
  await db.transaction(c=>applyMigrations(c,'bill_entries',versions));
  assert.deepEqual((await db.query('SELECT count(*)::int n,max(id)::text last FROM bill_entries.entries')).rows,before);
  const {rows}=await db.query("SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='bill_entries' AND tablename='entries'");
  assert.match(rows.find(row=>row.indexname==='entries_user_page')?.indexdef??'',/USING btree \(tenant_id, user_id, id\)$/);
  assert.ok(rows.some(row=>row.indexname==='entries_tenant_id_user_id_operation_id_key'),'the unique operation index stays');
  assert.equal((await db.query("SELECT count(*)::int n FROM bill_entries.__xyuno_migrations WHERE component='billing'")).rows[0].n,versions.length);
 });
 await t.test('the ledger listing reads the index in order, also with sequential scans disabled, and returns the same rows',async()=>{
  await db.query('ANALYZE bill_entries.entries');
  const read=async setting=>db.transaction(async c=>{
   if(setting)await c.query(setting);
   const plan=(await c.query(listing,['9223372036854775807'])).rows.map(row=>row['QUERY PLAN']).join('\n');
   const rows=(await c.query("SELECT id::text FROM bill_entries.entries WHERE tenant_id='t' AND user_id='stale' AND id<$1::bigint ORDER BY id DESC LIMIT 20",['9223372036854775807'])).rows;
   return {plan,rows};
  });
  const planned=await read('');
  assert.match(planned.plan,/entries_user_page/);
  const forced=await read('SET LOCAL enable_seqscan=off');
  assert.match(forced.plan,/entries_user_page/);
  assert.equal(forced.rows.length,20);
  assert.deepEqual(forced.rows,planned.rows);
  const expected=(await db.query("SELECT id::text FROM bill_entries.entries WHERE tenant_id='t' AND user_id='stale' ORDER BY id DESC LIMIT 20")).rows;
  assert.deepEqual(planned.rows,expected);
 });
});
