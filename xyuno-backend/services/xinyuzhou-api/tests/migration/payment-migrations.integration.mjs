import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {applyMigrations,migrateComponent} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
// Batch 3: product v22 appends the payment tables and widens the order mode; nothing existing is rewritten.
const code=async promise=>{try{await promise;}catch(error){return error.code??error.message;}return undefined;};
async function cluster(t,schema){
 const pg=temporaryPostgres(),db=new Database(pg.config,schema);
 t.after(async()=>{await db.close();pg.close();});
 await db.migrate();
 return {pg,db};
}
const snapshot=async db=>({
 orders:(await db.query('SELECT id,account_id,product_id,status,payment_mode,snapshot FROM product_orders ORDER BY id')).rows,
 accounts:(await db.query('SELECT id,tenant_id FROM accounts ORDER BY id')).rows,
});
test('product v22 upgrades a populated v21 schema and an empty one',async t=>{
 const {db}=await cluster(t,'pay_up');
 const versions=componentMigrations('product',db.schema);
 assert.ok(versions.at(-1).version>=22,'v22 is installed with every later version');
 await t.test('a v21 schema with orders keeps every row, and the sandbox flow still works',async()=>{
  await db.transaction(c=>applyMigrations(c,db.schema,versions.slice(0,21)));
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','t','up-a1','{}')");
  await db.query(`INSERT INTO product_orders(id,account_id,product_id,snapshot,status) VALUES('order_old','a1','p1','{"k":1}','paid')`);
  await assert.rejects(db.query(`INSERT INTO product_orders(id,account_id,product_id,snapshot,payment_mode) VALUES('o_w','a1','p1','{}','wechat')`),/payment_mode/,'before v22 only sandbox is accepted');
  const before=await snapshot(db);
  await db.transaction(c=>applyMigrations(c,db.schema,versions));
  assert.deepEqual(await snapshot(db),before);
  await db.query(`INSERT INTO product_orders(id,account_id,product_id,snapshot) VALUES('order_sand','a1','p1','{}')`);
  await db.query(`INSERT INTO product_orders(id,account_id,product_id,snapshot,payment_mode) VALUES('o_w','a1','p1','{}','wechat'),('o_a','a1','p1','{}','alipay')`);
  await assert.rejects(db.query(`INSERT INTO product_orders(id,account_id,product_id,snapshot,payment_mode) VALUES('o_x','a1','p1','{}','bank')`),/payment_mode/,'no other mode is accepted');
  await db.query(`INSERT INTO product_orders(id,account_id,product_id,snapshot,payment_mode) VALUES('o_i','a1','p1','{}','apple')`);
  await db.transaction(c=>applyMigrations(c,db.schema,versions));
  assert.equal((await db.query("SELECT count(*)::int n FROM __xyuno_migrations WHERE component='product'")).rows[0].n,versions.length);
 });
 await t.test('an empty schema installs every version',async()=>{
  const other=new Database(db.pool.options,'pay_new');
  t.after(()=>other.close());
  await other.migrate();
  await other.transaction(c=>migrateComponent(c,'product','pay_new'));
  assert.equal((await other.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='pay_new' AND tablename IN ('payment_offers','payment_attempts','payment_receipts','payment_notifications','payment_reviews')")).rows[0].n,5);
 });
});
test('payment rows keep their frozen facts and the transaction number belongs to one order',async t=>{
 const {db}=await cluster(t,'pay_rules');
 await db.transaction(c=>migrateComponent(c,'product','pay_rules'));
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','t','up-a1','{}')");
 const order=async(id,mode='wechat')=>db.query(`INSERT INTO product_orders(id,account_id,product_id,snapshot,payment_mode) VALUES($1,'a1','p1','{}',$2)`,[id,mode]);
 const attempt=(id,extra={})=>db.query(`INSERT INTO payment_attempts(order_id,channel,merchant,app_id,out_trade_no,total,currency,trade_type,source_digest,expires_at)
  VALUES($1,$2,'m1','app1',$3,100,'CNY','NATIVE','\\x00',now()+interval '15 minutes')`,[id,extra.channel??'wechat',extra.no??id]);
 await order('o1');await attempt('o1');await order('o2');await attempt('o2');
 await t.test('the attempt identity cannot change but its progress can',async()=>{
  await db.query("UPDATE payment_attempts SET state='issued',issued_at=now() WHERE order_id='o1'");
  assert.equal(await code(db.query("UPDATE payment_attempts SET total=200 WHERE order_id='o1'")),'23000');
  assert.equal(await code(db.query("UPDATE payment_attempts SET out_trade_no='other' WHERE order_id='o1'")),'23000');
  assert.equal(await code(db.query("DELETE FROM payment_attempts WHERE order_id='o1'")),'23000');
  assert.equal(await code(db.query("UPDATE payment_attempts SET state='ready' WHERE order_id='o1'")),'23514','ready cannot carry an issue mark');
 });
 await t.test('the same merchant order number cannot be reused, in either channel namespace',async()=>{
  await order('o3');
  assert.equal(await code(attempt('o3',{no:'o1'})),'23505');
  await attempt('o3',{no:'o1',channel:'alipay'});
 });
 await t.test('a transaction number belongs to one order and a receipt is never rewritten',async()=>{
  await db.query("INSERT INTO payment_receipts(order_id,channel,merchant,transaction_id,total,currency) VALUES('o1','wechat','m1','tx1',100,'CNY')");
  assert.equal(await code(db.query("INSERT INTO payment_receipts(order_id,channel,merchant,transaction_id,total,currency) VALUES('o2','wechat','m1','tx1',100,'CNY')")),'23505');
  await db.query("INSERT INTO payment_receipts(order_id,channel,merchant,transaction_id,total,currency) VALUES('o3','alipay','m1','tx1',100,'CNY')");
  await db.query("UPDATE payment_receipts SET payer_total=100 WHERE order_id='o1'");
  await db.query("UPDATE payment_receipts SET delivered_at=now() WHERE order_id='o1'");
  assert.equal(await code(db.query("UPDATE payment_receipts SET payer_total=1 WHERE order_id='o1'")),'23000');
  assert.equal(await code(db.query("UPDATE payment_receipts SET delivered_at=NULL WHERE order_id='o1'")),'23000');
  assert.equal(await code(db.query("UPDATE payment_receipts SET transaction_id='tx9' WHERE order_id='o1'")),'23000');
  assert.equal(await code(db.query("DELETE FROM payment_receipts WHERE order_id='o1'")),'23000');
 });
 await t.test('offers are append-only and keep the product shape',async()=>{
  const offer=(sku,revision,extra='')=>db.query(`INSERT INTO payment_offers(tenant_id,sku,revision,kind,name,amount_minor,base_points,first_bonus_points,regular_bonus_points,days,channels,updated_by)
   VALUES('*',$1,$2,${extra||"'credits','n',600,6,2,1,NULL,'{wechat}'"},'boss')`,[sku,revision]);
  await offer('pack6',1);await offer('pack6',2);
  assert.equal(await code(offer('pack6',2)),'23505');
  assert.equal(await code(db.query("UPDATE payment_offers SET name='x'")),'23000');
  assert.equal(await code(db.query("DELETE FROM payment_offers")),'23000');
  assert.equal(await code(offer('bad',1,"'credits','n',600,0,0,0,NULL,'{wechat}'")),'23514','a pack needs a base amount');
  assert.equal(await code(offer('bad',1,"'membership','n',600,6,0,0,30,'{wechat}'")),'23514','a membership carries days and no points');
  assert.equal(await code(offer('bad',1,"'credits','n',600,6,0,0,NULL,'{apple}'")),'23514','only the two channels');
  await offer('vip',1,"'membership','月卡',3000,0,0,0,30,'{wechat,alipay}'");
 });
 await t.test('review evidence is frozen, a conclusion is final, and an open review is unique',async()=>{
  const review=(id,kind='discrepancy')=>db.query(`INSERT INTO payment_reviews(id,account_id,order_id,kind,channel,evidence) VALUES($1,'a1','o1',$2,'wechat','{"reason":"x"}')`,[id,kind]);
  await review('r1');
  assert.equal(await code(review('r2')),'23505','the same order and kind has one open review');
  await review('r3','refund_signal');
  assert.equal(await code(db.query(`UPDATE payment_reviews SET evidence='{}' WHERE id='r1'`)),'23000');
  assert.equal(await code(db.query(`UPDATE payment_reviews SET order_id='o2' WHERE id='r1'`)),'23000');
  assert.equal(await code(db.query(`UPDATE payment_reviews SET status='concluded' WHERE id='r1'`)),'23514','a conclusion needs its value');
  await db.query(`UPDATE payment_reviews SET status='concluded',conclusion='no_action',reason='checked',reviewed_by='op',decided_at=now() WHERE id='r1'`);
  assert.equal(await code(db.query(`UPDATE payment_reviews SET conclusion='verified_paid' WHERE id='r1'`)),'23000');
  assert.equal(await code(db.query(`DELETE FROM payment_reviews WHERE id='r1'`)),'23000');
  await review('r4');
 });
});
test('payment reviews reach the case archive outbox with their evidence frozen in the submission',async t=>{
 const {db}=await cluster(t,'pay_case');
 await db.transaction(c=>migrateComponent(c,'product','pay_case'));
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','t','up-a1','{}')");
 await db.query("UPDATE case_archive_settings SET enabled=true");
 await db.query(`INSERT INTO payment_reviews(id,account_id,order_id,kind,channel,evidence) VALUES('r1','a1','o1','trade_contested','wechat','{"reason":"receipt_mismatch","transaction_id":"tx1"}')`);
 await db.query(`UPDATE payment_reviews SET status='concluded',conclusion='refund_handled',reason='done',reviewed_by='op',decided_at=now() WHERE id='r1'`);
 const submission=(await db.query("SELECT tenant_id,account_id,evidence FROM case_archive_submissions WHERE domain='payment_review'")).rows;
 assert.equal(submission.length,1);
 assert.equal(submission[0].tenant_id,'t');
 assert.equal(submission[0].evidence.evidence.transaction_id,'tx1');
 const events=(await db.query("SELECT status,outcome FROM case_archive_outbox WHERE domain='payment_review' ORDER BY version")).rows;
 assert.deepEqual(events.map(e=>e.status),['pending','concluded']);
 assert.equal(events[1].outcome.conclusion,'refund_handled');
 assert.equal('evidence' in events[1].outcome,false,'events carry state, not the frozen evidence');
});
