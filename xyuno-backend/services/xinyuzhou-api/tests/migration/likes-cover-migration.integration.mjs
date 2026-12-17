import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';
test('likes covering index upgrades product v10 and repeated migration preserves index and journal',async t=>{
   const temporary=process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres();
   const d=new Database(temporary.config,'likes_cover');t.after(async()=>{await d.close();await temporary.close()});await d.migrate();
   const versions=componentMigrations('product',d.schema).slice(0,11);
   await d.transaction(c=>applyMigrations(c,d.schema,versions.slice(0,10)));
   await d.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','t','u'); INSERT INTO product_likes(account_id,target_type,target_id,like_count) VALUES('a','publication','work',3)");
   const index=async()=>(await d.query(`SELECT i.indexrelid::int AS oid,i.indisvalid,i.indisready,i.indnkeyatts,i.indnatts,
    pg_get_indexdef(i.indexrelid) AS definition FROM pg_index i
    WHERE i.indexrelid=to_regclass('likes_cover.product_likes_target_cover')`)).rows;
   assert.deepEqual(await index(),[]);
   const before=(await d.query("SELECT * FROM __xyuno_migrations WHERE component='product' ORDER BY version")).rows;
   const result=await d.transaction(c=>applyMigrations(c,d.schema,versions));
   assert.deepEqual(result.filter(r=>r.mode==='installed'),[{component:'product',version:11,mode:'installed'}]);
   const created=await index();assert.equal(created.length,1);
   assert.deepEqual({...created[0],oid:undefined},{oid:undefined,indisvalid:true,indisready:true,indnkeyatts:2,indnatts:3,
    definition:'CREATE INDEX product_likes_target_cover ON likes_cover.product_likes USING btree (target_type, target_id) INCLUDE (like_count)'});
   assert.deepEqual((await d.query('SELECT like_count FROM product_likes')).rows,[{like_count:3}]);
   const journal=(await d.query("SELECT * FROM __xyuno_migrations WHERE component='product' ORDER BY version")).rows;
   assert.deepEqual(journal.slice(0,10),before);assert.equal(journal.at(-1).checksum,versions.at(-1).checksum);
   await d.transaction(c=>applyMigrations(c,d.schema,versions));
   assert.deepEqual(await index(),created);
   assert.deepEqual((await d.query("SELECT * FROM __xyuno_migrations WHERE component='product' ORDER BY version")).rows,journal);
  });
