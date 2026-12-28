import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { migrateComponent } from '../../src/data/migrations/runner.js';
import { Database } from '../../src/data/database.js';
import { PgProductAccountsRepository } from '../../src/data/repositories/product-accounts.js';
import { betaAccountsRead,betaAccountsWrite,recordActivity } from '../../src/runtime/product-accounts.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';
async function fixture(t){
 const pg=process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres(),db=new Database(pg.config,'product_accounts');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.transaction(c=>migrateComponent(c,'product'));
 await db.query(`CREATE TABLE IF NOT EXISTS browser_sessions (digest text PRIMARY KEY,account_id text NOT NULL REFERENCES accounts(id),credential text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),idle_until timestamptz NOT NULL,expires_at timestamptz NOT NULL); ALTER TABLE browser_sessions ADD COLUMN IF NOT EXISTS support_only boolean NOT NULL DEFAULT false; CREATE INDEX IF NOT EXISTS browser_sessions_expiry ON browser_sessions(idle_until)`);
 return {db};
}
test('account operations keep tenant scoping, status revocation, savepoints, backfill and CSV',async t=>{
 const {db}=await fixture(t),actor={id:'operator'};
 await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES ('a','tenant-a','a','{"name":"=危险公式,中文"}'),('b','tenant-a','b','{}'),('c','tenant-b','c','{}')`);
 const read=(tail='',tenant=null,query='')=>db.transaction(c=>betaAccountsRead(c,{parts:['accounts',...(tail?[tail]:[])],query:new URLSearchParams(query),tenant}));
 const write=(id,body,tenant=null,method='PATCH')=>db.transaction(c=>betaAccountsWrite(c,{actor,parts:['accounts',id],body,tenant,method}));
 await t.test('search/export/cursor/details are account scoped',async()=>{
  assert.equal((await read('', 'tenant-a')).items.length,2);
  await assert.rejects(read('c','tenant-a'),{status:404,code:'not_found'});
  assert.equal((await read('a')).email, null);
  await db.query(readFileSync(new URL('../../backend/auth/email-schema.sql',import.meta.url),'utf8'));
  await db.query("INSERT INTO email_accounts(email,account_id,password_hash,credential,allocation_subject,consent_version) VALUES ('fixture@qq.com','a','test','test','subject','test')");
  await db.query("INSERT INTO account_contact_phones(account_id,phone) VALUES ('a','13800000000')");
  const detail=await read('a','tenant-a');
  assert.equal(detail.email,'fixture@qq.com');
  assert.equal(detail.phone,'13800000000');
  assert.equal(detail.upstream_user_id,'a');
  assert.equal((await read('b','tenant-a')).email,null);
  assert.equal((await read('', 'tenant-a')).items[0].phone,undefined);
  const one=await read('',null,'limit=1');assert.ok(one.next_cursor);
  const two=await read('',null,'limit=1&cursor='+one.next_cursor);assert.notEqual(one.items[0].id,two.items[0].id);
  const csv=await read('export',null,'q=危险公式');assert.ok(csv.csv.startsWith('\uFEFF'));assert.match(csv.csv,/'=危险公式/);
  await assert.rejects(read('missing',null,'status=invalid'),{code:'invalid_status'});
  await assert.rejects(read('missing',null,'before=wrong'),{code:'not_found'});
 });
 await t.test('list and CSV project nickname only while account details preserve editable display',async()=>{
  const display={name:'=危险公式,中文',bio:'完整简介',avatar:'data:image/png;base64,'+'A'.repeat(100000)};
  await db.query("UPDATE accounts SET display=$1 WHERE id='a'",[display]);
  const args=['tenant-a','',false,'危险公式',null];
  const [list,exported]=await db.transaction(async c=>{
   const repository=new PgProductAccountsRepository(c);
   return [await repository.listAccounts(args,{field:'name',direction:'asc'},null,10),await repository.exportAccounts(args)];
  });
  assert.deepEqual(list.rows.map(row=>row.display),[{name:display.name}]);
  assert.deepEqual(exported.rows.map(row=>row.display),[{name:display.name}]);
  assert.deepEqual((await read('a','tenant-a')).display,display);
  const csv=await read('export','tenant-a','q=危险公式');
  assert.match(csv.csv,/'=危险公式/);
  assert.doesNotMatch(csv.csv,/data:image|完整简介/);
 });
 await t.test('beta flag is independent of status and scoped to the tenant',async()=>{
  assert.deepEqual((await read('',null,'beta=true')).items,[]);
  await write('b',{is_beta:true,expected_beta:false},'tenant-a');
  assert.deepEqual((await read('',null,'beta=true')).items.map(a=>a.id),['b']);
  assert.match((await read('export','tenant-a','beta=true')).csv,/"b","是","正常"/);
  assert.equal((await read('b','tenant-a')).is_beta,true);
  await assert.rejects(write('b',{is_beta:false,expected_beta:false},'tenant-a'),{code:'account_conflict'});
  await assert.rejects(write('b',{is_beta:false,expected_beta:true},'tenant-b'),{code:'not_found'});
 });
 await t.test('suspension and re-enable revoke sessions and visits; invalid writes roll back',async()=>{
  await db.query("INSERT INTO browser_sessions(digest,account_id,credential,idle_until,expires_at) VALUES('old','a','fixture',now()+interval '1 day',now()+interval '2 days')");
  await db.query("INSERT INTO account_activity_visits(account_id,visit_id,sequence,last_seen_at) VALUES('a','visit-aaa',1,now())");
  await assert.rejects(write('a',{status:'suspended',reason:''}),{code:'invalid_field'});
  assert.equal((await db.query("SELECT count(*)::int n FROM browser_sessions WHERE account_id='a'")).rows[0].n,1);
  const suspended=await write('a',{status:'suspended',reason:' 身份核对 '});assert.equal(suspended.product_status,'suspended');
  assert.equal((await db.query("SELECT count(*)::int n FROM browser_sessions WHERE account_id='a'")).rows[0].n,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM account_activity_visits WHERE account_id='a'")).rows[0].n,0);
  await assert.rejects(write('a',{status:'active',expected_status:'active'}),{code:'status_conflict'});
  await write('a',{status:'active',expected_status:'suspended'});
  const detail=await read('a');assert.equal(detail.actions.length,2);assert.equal(detail.actions.find(row=>row.action==='account_suspend').details.reason,'身份核对');
 });
 await t.test('batch isolates each account with savepoints and preserves sorted unique order',async()=>{
  await db.query("UPDATE accounts SET product_status='deactivated' WHERE id='b'");
  const result=await write('batch-suspend',{ids:['missing','b','a','a','c'],reason:'batch'},'tenant-a','POST');
  assert.equal(result.succeeded,1);assert.equal(result.skipped,3);assert.deepEqual(result.results.map(row=>row.id),['a','b','c','missing']);
  assert.equal((await db.query("SELECT product_status FROM accounts WHERE id='c'")).rows[0].product_status,'active');
  await assert.rejects(write('b',{status:'active'}),{code:'account_deactivated'});
  await assert.rejects(write('batch-suspend',{ids:[],reason:'batch'},null,'PATCH'),{code:'method_not_allowed',status:405});
 });
 await t.test('backfill keeps shared identity lock, normalization, conflict priority and single assignment',async()=>{
  await write('a',{xiaohongshu_id:'ABC_123'});
  assert.equal((await read('a')).xiaohongshu_id,'abc_123');
  await assert.rejects(write('c',{xiaohongshu_id:'abc_123'}),{code:'xiaohongshu_suspended'});
  await assert.rejects(write('a',{xiaohongshu_id:'other123'}),{code:'already_recorded'});
  await assert.rejects(write('missing',{xiaohongshu_id:'abc_123'}),{code:'xiaohongshu_suspended'});
 });
 await t.test('soft delete hides accounts in every admin view, preserves activity and refuses reactivation',async()=>{
  await db.query("INSERT INTO account_activity_days(account_id,day,active_ms) VALUES ('a',current_date,1234)");
  await assert.rejects(write('a',{expected_status:'suspended'},'tenant-b','DELETE'),{code:'not_found'});
  await assert.rejects(write('a',{},'tenant-a','DELETE'),{code:'invalid_status'});
  await write('a',{expected_status:'suspended'},'tenant-a','DELETE');
  assert.deepEqual((await read('','tenant-a')).items.map(a=>a.id),['b']);
  for (const query of ['q=危险公式','status=suspended','beta=false']) {
   const list=await read('','tenant-a',query);
   assert.equal(list.total,0);
   assert.deepEqual(list.items,[]);
  }
  assert.doesNotMatch((await read('export','tenant-a')).csv,/危险公式/);
  await assert.rejects(read('a','tenant-a'),{code:'not_found'});
  await assert.rejects(write('a',{status:'active',expected_status:'suspended'}),{code:'not_found'});
  await assert.rejects(write('a',{is_beta:true,expected_beta:false}),{code:'not_found'});
  assert.equal((await write('batch-suspend',{ids:['a'],reason:'batch'},'tenant-a','POST')).succeeded,0);
  assert.equal((await db.query("SELECT active_ms FROM account_activity_days WHERE account_id='a'")).rows[0].active_ms,'1234');
  assert.equal((await db.query("SELECT product_status FROM accounts WHERE id='a'")).rows[0].product_status,'deleted');
 });

 await t.test('profile edits are atomic, revision checked and preserve other display fields',async()=>{
  const id='profile-bundle', before={name:'before',bio:'keep',avatar:'keep'};
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES ($1,'tenant-a',$1,$2)",[id,before]);
  const {revision}=await read(id);
  const edit={display_name:'after',revision,is_beta:true,expected_beta:false,xiaohongshu_id:'QA_12345'};
  await assert.rejects(write(id,edit,'tenant-b'),{code:'not_found'});
  await assert.rejects(write(id,{...edit,revision:revision+1}),{code:'revision_conflict'});
  await assert.rejects(write(id,{...edit,xiaohongshu_id:'?'}),{code:'invalid_xiaohongshu'});
  const unchanged=await read(id);
  assert.deepEqual(unchanged.display,before);
  assert.equal(unchanged.is_beta,false);
  assert.equal(unchanged.xiaohongshu_id,null);
  await write(id,edit,'tenant-a');
  const saved=await read(id);
  assert.deepEqual(saved.display,{...before,name:'after'});
  assert.equal(saved.revision,revision+1);
  assert.equal(saved.is_beta,true);
  assert.equal(saved.xiaohongshu_id,'qa_12345');
  await assert.rejects(write(id,{display_name:'stale',revision}),{code:'revision_conflict'});
  await assert.rejects(write(id,{display_name:'partial',revision:saved.revision,is_beta:false,expected_beta:true,xiaohongshu_id:'abc_123'}),{code:'xiaohongshu_registered'});
  const final=await read(id);
  assert.equal(final.is_beta,true);
  assert.equal(final.display.name,'after');
  assert.equal(final.revision,saved.revision);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM product_operations WHERE resource_id=$1",[id])).rows[0].n,3);
  await assert.rejects(write(id,{phone:'+8613800000000'}),{code:'revision_required'});
  await assert.rejects(write(id,{revision:saved.revision,phone:'123'}),{code:'invalid_phone'});
  await assert.rejects(write(id,{revision:saved.revision,email:'xy@example.test'}),{code:'email_unbound'});
  await write(id,{revision:saved.revision,phone:'+8613800000000',display_bio:'新的简介',display_avatar:'avatar2',xiaohongshu_id:'qa_23456'},'tenant-a');
  const updated=await read(id);
  assert.deepEqual(updated.display,{name:'after',bio:'新的简介',avatar:'avatar2'});
  assert.equal(updated.xiaohongshu_id,'qa_23456');
  assert.equal(updated.phone,'+8613800000000');
  await write(id,{revision:updated.revision,phone:null,xiaohongshu_id:null});
  const cleared=await read(id);
  assert.equal(cleared.phone,null);
  assert.equal(cleared.xiaohongshu_id,null);

 });
});

test('foreground ledger deduplicates tabs and retries, excludes long gaps, splits midnight and caps each day',async t=>{
  const f=await fixture(t);
  const {rows:[account]}=await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('activity-account','fixture','activity') RETURNING *");
  let now=Date.parse('2026-11-03T15:58:00Z');
  const write=(visit,sequence,active_ms,active=true)=>f.db.transaction(c=>recordActivity(c,account,{visit_id:visit,sequence,active_ms,active},now));
  const sum=async()=>Number((await f.db.query('SELECT total_ms FROM account_activity WHERE account_id=$1',[account.id])).rows[0].total_ms);
  await write('visit-aaa',0,0);await write('visit-bbb',0,0);
  for(let i=1;i<=10;i++){now+=30000;assert.equal((await write('visit-aaa',i,30000)).recorded_ms,30000);assert.equal((await write('visit-bbb',i,30000)).recorded_ms,0);assert.equal((await write('visit-aaa',i,30000)).recorded_ms,0);}
  assert.equal(await sum(),300000);
  const days=(await f.db.query('SELECT day::text,active_ms::int FROM account_activity_days ORDER BY day')).rows;
  assert.deepEqual(days,[{day:'2026-11-03',active_ms:120000},{day:'2026-11-04',active_ms:180000}]);
  now+=300000;assert.equal((await write('visit-aaa',11,120000)).recorded_ms,0);assert.equal(await sum(),300000);
  now+=30000;await write('visit-aaa',12,0,false);assert.equal(await sum(),300000);
  // Reach the daily cap with persisted prior activity, then cross it through the endpoint.
  await f.db.query("UPDATE account_activity_days SET active_ms=57590000 WHERE account_id=$1 AND day='2026-11-04'",[account.id]);
  now+=30000;assert.equal((await write('visit-aaa',13,30000)).recorded_ms,10000);
  now+=30000;assert.equal((await write('visit-aaa',14,30000)).recorded_ms,0);
  assert.equal(Number((await f.db.query("SELECT active_ms FROM account_activity_days WHERE day='2026-11-04'")).rows[0].active_ms),57600000);
  for(let i=0;i<31;i++)await write('bounded-visit-'+i,0,0);
  await assert.rejects(write('overflow-visit',0,0),{code:'activity_rate_limited'});
  now+=120001;assert.equal((await write('fresh-visit',0,0)).recorded_ms,0);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM account_activity_visits WHERE account_id=$1',[account.id])).rows[0].n,1);
});
