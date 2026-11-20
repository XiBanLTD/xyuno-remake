import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {sql,eq} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import {accounts,accountActivityDays,productEventReceipts,billingExecutions,billingWallets,personas,registrationInvites} from '../../src/data/schema/tables.js';
const packagePath=fileURLToPath(import.meta.url).split('/tests/')[0].replace(/\/dist$/,'');
test('typed schema preserves pg values, defaults, search_path and same-connection rollback',async()=>{
 const temporary=process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres();const client=new pg.Client(temporary.config);await client.connect();
 try{
  await client.query('CREATE SCHEMA codec; SET search_path=codec,public');
  for(const path of ['backend/db/schema.sql','backend/auth/email-schema.sql','backend/product/schema.sql','backend/billing/002_billing.sql'])await client.query(readFileSync(packagePath+'/'+path,'utf8'));
  await client.query("INSERT INTO registration_invites(code,app_id,created_by,revision) VALUES('LEGACY-INVITE','app','root',2)");
  await client.query(readFileSync(packagePath+'/backend/migrations/0003-registration-invite-content.sql','utf8'));
  assert.deepEqual((await client.query('SELECT code,revision,policy_tenant_id,share_text FROM registration_invites')).rows,
    [{code:'LEGACY-INVITE',revision:2,policy_tenant_id:null,share_text:'欢迎参加内测 🎉'}]);
  const orm=drizzle({client});
  await orm.insert(accounts).values({id:'account',tenant_id:'tenant',upstream_user_id:'user',display:{name:'中文',nested:{yes:true}},created_at:sql`'2026-01-02 03:04:05.123456+08'::timestamptz`});
  assert.deepEqual(await orm.select().from(accounts),(await client.query('SELECT * FROM accounts')).rows);
  await client.query("INSERT INTO account_activity_days(account_id,day,active_ms) VALUES('account','2026-02-03',123)");
  assert.deepEqual(await orm.select().from(accountActivityDays),(await client.query('SELECT * FROM account_activity_days')).rows);
  const day=(await client.query('SELECT day FROM account_activity_days')).rows[0].day;
  await client.query('DELETE FROM account_activity_days');await orm.insert(accountActivityDays).values({account_id:'account',day,active_ms:'123'});
  assert.equal((await client.query('SELECT day::text FROM account_activity_days')).rows[0].day,'2026-02-03');
  await orm.insert(productEventReceipts).values({account_id:'account',category:'all',through_seq:'9007199254740993'});
  assert.deepEqual(await orm.select().from(productEventReceipts),(await client.query('SELECT * FROM product_event_receipts')).rows);
  await orm.insert(billingWallets).values({tenant_id:'tenant',user_id:'user'});
  await orm.insert(billingExecutions).values({tenant_id:'tenant',user_id:'user',request_id:'req',fingerprint:'f',model:'m',price:{},status:'reserved',cost_microcredits:'12.34567890123456789'});
  assert.deepEqual(await orm.select().from(billingExecutions),(await client.query('SELECT * FROM billing.executions')).rows);
  const invitation=(await orm.insert(registrationInvites).values({code:'codec-invite',app_id:'app',created_by:'root'}).returning())[0];assert.equal(typeof invitation.id,'string');assert.deepEqual(await orm.select().from(registrationInvites),(await client.query('SELECT * FROM registration_invites')).rows);
  await assert.rejects(client.query("INSERT INTO registration_invites(id,code,app_id,created_by) VALUES(999,'explicit','app','root')"),e=>e.code==='428C9');
  await client.query('BEGIN');await orm.insert(personas).values({id:'p',account_id:'account',name:'persona'});assert.equal((await orm.select().from(personas)).length,1);await client.query('ROLLBACK');assert.equal((await orm.select().from(personas)).length,0);
  await client.query('CREATE SCHEMA other; SET search_path=other,public');await client.query('CREATE TABLE accounts(LIKE codec.accounts INCLUDING ALL)');await client.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('other','t','u')");assert.equal((await orm.select({id:accounts.id}).from(accounts))[0].id,'other');assert.equal((await orm.select().from(billingWallets)).length,1);
 }finally{await client.end();await temporary.close()}
});
