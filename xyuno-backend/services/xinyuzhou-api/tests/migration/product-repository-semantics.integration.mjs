import test from 'node:test';
import assert from 'node:assert/strict';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { Database } from '../../src/runtime/legacy-database.js';
import { ProductService } from '../../src/runtime/product.js';
import { PgSocialRepository } from '../../src/data/repositories/product-social.js';
import { PgCommerceRepository } from '../../src/data/repositories/product-commerce.js';

test('product repositories preserve pg dates, JSON arrays and transactional notification batching', async t=>{
 const postgres=temporaryPostgres(),db=new Database(postgres.config,'product_semantics');
 let product;
 t.after(async()=>{clearInterval(product?.dashboardSampler);await db.close();postgres.close();});
 await db.migrate();product=new ProductService(db);await product.migrate();
 await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','fixture','a'),('b','fixture','b')`);
 await db.transaction(async c=>{
  const repo=new PgSocialRepository(c);
  await repo.insertPost(['post-a','a','fixture',null,'public']);
  const mentions=['a','comma,value','brace{value}','quote"value','斜杠\\文字'];
  const row=(await repo.insertComment(['comment-a','b','post','post-a','fixture',JSON.stringify(mentions)])).rows[0];
  assert.deepEqual(row.mentions,mentions);
  assert.ok(row.created_at instanceof Date);
  assert.deepEqual(row,(await c.query(`SELECT * FROM product_comments WHERE id='comment-a'`)).rows[0]);
  await repo.insertThread(['thread-a','a','group',null,'fixture']);
  await repo.insertMember(['thread-a','a']);
  assert.ok((await repo.members(['thread-a'])).rows[0].joined_at instanceof Date);
  const commerce=new PgCommerceRepository(c);
  const starts=new Date('2020-01-01T00:00:00.000Z'),ends=new Date('2040-01-01T00:00:00.000Z');
  const activity=(await commerce.insertActivity(['activity-a','fixture','fixture','',1,2,true,starts,ends])).rows[0];
  assert.deepEqual(activity,(await c.query(`SELECT * FROM product_activities WHERE id='activity-a'`)).rows[0]);
  assert.ok(activity.starts_at instanceof Date);assert.ok(activity.ends_at instanceof Date);
 });
 await t.test('typed ordinary writes preserve conflict, rowCount and rollback semantics',async()=>{
  await db.transaction(async c=>{
   const repo=new PgSocialRepository(c);
   const first=await repo.addLike(['a','post','post-a'],'post');
   assert.deepEqual(first.rows,(await c.query(`SELECT account_id,like_count FROM product_likes WHERE account_id='a' AND target_type='post' AND target_id='post-a'`)).rows);
   assert.equal(first.rowCount,1);
   assert.deepEqual((await repo.addLike(['a','post','post-a'],'post')).rows,[]);
   const removed=await repo.removeLike(['a','post','post-a']);
   assert.deepEqual(removed.rows,[{account_id:'a'}]);assert.equal(removed.rowCount,1);
   assert.equal((await repo.removeLike(['a','post','post-a'])).rowCount,0);
  });
  await assert.rejects(db.transaction(async c=>{
   const repo=new PgSocialRepository(c);
   await repo.addLike(['a','publication','publication-fixture'],'publication');
   const incremented=await repo.addLike(['a','publication','publication-fixture'],'publication');
   assert.deepEqual(incremented.rows,[{account_id:'a',like_count:2}]);
   const raw=(await c.query(`SELECT account_id,like_count FROM product_likes WHERE account_id='a' AND target_type='publication' AND target_id='publication-fixture'`)).rows;
   assert.deepEqual(incremented.rows,raw);
   throw new Error('ordinary rollback');
  }),/ordinary rollback/);
  assert.equal((await db.query(`SELECT count(*)::int n FROM product_likes WHERE target_id='publication-fixture'`)).rows[0].n,0);
 });
 await t.test('due notifications aggregate once and rollback together with event allocation',async()=>{
  await db.transaction(async c=>{
   const repo=new PgSocialRepository(c);
   await repo.appendLikeBatch(['b','post-a','a',JSON.stringify({actor_name:'b'})]);
   await repo.appendLikeBatch(['b','post-a','a',JSON.stringify({actor_name:'b'})]);
  });
  await product.flushLikeNotifications();
  assert.equal((await db.query(`SELECT count(*)::int n FROM product_events WHERE kind='like'`)).rows[0].n,0);
  await db.query(`UPDATE product_like_notifications SET due_at=now()-interval '1 second'`);
  await assert.rejects(db.transaction(async c=>{await product.flushLikeNotifications(c);throw new Error('fixture rollback');}),/fixture rollback/);
  assert.equal((await db.query(`SELECT count(*)::int n FROM product_events WHERE kind='like'`)).rows[0].n,0);
  assert.equal((await db.query(`SELECT like_count FROM product_like_notifications`)).rows[0].like_count,2);
  await product.flushLikeNotifications();await product.flushLikeNotifications();
  const events=(await db.query(`SELECT * FROM product_events WHERE kind='like'`)).rows;
  assert.equal(events.length,1);assert.equal(events[0].payload.count,2);
  assert.equal((await db.query(`SELECT count(*)::int n FROM product_like_notifications`)).rows[0].n,0);
 });
});
