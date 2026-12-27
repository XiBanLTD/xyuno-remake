import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {LegacyProductCore} from '../../src/runtime/product-core.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
// product v18: product_collections.album_id references product_albums(id) ON DELETE SET NULL, and the other indexes of the table lead with
// account_id or are partial on publication_id / work_id. Deleting an album looks up its collections by album_id alone.
test('product_collections has an index led by album_id for the album foreign key',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'collection_album_index');
 t.after(async()=>{await db.close();pg.close();});await db.migrate();
 await new LegacyProductCore(db,'collection_album_index').migrate();
 await t.test('index: plain btree on album_id, next to the account_id leading ones',async()=>{
  const {rows}=await db.query("SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='collection_album_index' AND tablename='product_collections'");
  const definition=rows.find(row=>row.indexname==='product_collections_album_id')?.indexdef;
  assert.match(definition??'',/USING btree \(album_id\)$/);
  assert.ok(rows.some(row=>row.indexname==='product_collections_album'),'the (account_id, album_id) index stays');
 });
 await t.test('the album_id lookup of the foreign key reads the index, and deleting an album clears album_id on its collections only',async()=>{
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','one','a1','{}')");
  await db.query("INSERT INTO product_albums(id,account_id,name) VALUES('al1','a1','one'),('al2','a1','two')");
  await db.query("INSERT INTO product_collections(id,account_id,work_id,album_id) VALUES('c1','a1','w1','al1'),('c2','a1','w2','al2'),('c3','a1','w3',NULL)");
  const plan=await db.transaction(async c=>{
   await c.query('SET LOCAL enable_seqscan=off');
   return (await c.query("EXPLAIN (COSTS OFF) SELECT 1 FROM product_collections WHERE album_id='al1'")).rows.map(row=>row['QUERY PLAN']).join('\n');
  });
  assert.match(plan,/product_collections_album_id/);
  await db.query("DELETE FROM product_albums WHERE id='al1'");
  assert.deepEqual((await db.query('SELECT id,album_id FROM product_collections ORDER BY id')).rows,[{id:'c1',album_id:null},{id:'c2',album_id:'al2'},{id:'c3',album_id:null}]);
 });
});
