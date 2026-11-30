// Isolated PostgreSQL verification of the real legacy report transaction methods.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const legacy = fileURLToPath(new URL('../xyuno/', pathToFileURL(root + '/'))).replace(/\/$/, '');
const deps = createRequire(`${root}/xyuno-backend/services/xinyuzhou-api/package.json`);
const exports = JSON.parse(readFileSync(`${legacy}/packages/xinyuzhou-contracts/package.json`)).exports;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@xinyuzhou/contracts' || specifier.startsWith('@xinyuzhou/contracts/')) {
    const key = specifier === '@xinyuzhou/contracts' ? '.' : `.${specifier.slice('@xinyuzhou/contracts'.length)}`;
    return { url: pathToFileURL(`${legacy}/packages/xinyuzhou-contracts/${exports[key]}`).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith(pathToFileURL(legacy + '/').href) && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'))
    return next(specifier, { ...context, parentURL: pathToFileURL(`${root}/xyuno-backend/${['parse5','css-tree'].includes(specifier) ? 'packages/xinyuzhou-contracts/index.mjs' : 'services/xinyuzhou-api/server.mjs'}`).href });
  return next(specifier, context);
} });
const { Database } = await import(`${legacy}/services/xinyuzhou-api/backend/db/database.mjs`);
const { BillingService } = await import(`${legacy}/services/xinyuzhou-api/backend/billing/service.mjs`);
const { BrowserSessions } = await import(`${legacy}/services/xinyuzhou-api/backend/auth/browser-sessions.mjs`);
const { ProductService } = await import(`${legacy}/services/xinyuzhou-api/backend/product/service.mjs`);
const meta = JSON.parse(readFileSync(`${root}/.runtime/business-v0-local/metadata.json`));
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname, 'localhost');
assert.match(dsn.searchParams.get('host'), /^\/private\/tmp\/xyuno-admin-pg-/);
assert.match(meta.database, /^xyuno_v0_readonly_[a-f0-9]{12}$/);
dsn.pathname = '/' + meta.database;
const schema = 'shared_accounts_' + randomBytes(6).toString('hex');
const billingSchema = schema + '_billing';
const db = new Database(dsn.href, schema, 3);
const billing = new BillingService(db, {schema:billingSchema});
const service = new ProductService(db, {billing});
const actor={id:'operator-a',role:'dealer',tenant_id:'tenant-a'};
const results=[];
const check=async(name,fn)=>{await fn();results.push(name);};
const call=(method,path,body,key='shared-'+randomBytes(8).toString('hex'),principal=actor)=>service.adminHandle({actor:principal,method,path:'/admin/v1/product/'+path,body,requestId:key});
const read=(path,principal=actor)=>{const [pathname,search='']=path.split('?');return service.adminHandle({actor:principal,method:'GET',path:'/admin/v1/product/'+pathname,url:new URL('http://local.invalid/?'+search)});};
const error=code=>e=>e.code===code;
try {
 await db.migrate();await service.migrate();await billing.migrate();await new BrowserSessions(db).migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('account-a','tenant-a','account-a','{\"name\":\"合成旧账号\"}'),('account-b','tenant-b','account-b','{}'),('account-c','tenant-a','account-c','{\"name\":\"非匹配账号\"}')");
 await check('old account search returns authoritative nickname and filtered total',async()=>{const r=await read('accounts?q=合成旧账号&limit=1');assert.equal(r.items.length,1);assert.equal(r.items[0].display.name,'合成旧账号');assert.equal(r.total,1);});
 await check('one-time xiaohongshu backfill preserves original request identity',async()=>{const b={xiaohongshu_id:'Synthetic123'};const r=await call('PATCH','accounts/account-a',b,'account-backfill-001');assert.equal(r.xiaohongshu_id,'synthetic123');assert.deepEqual(await call('PATCH','accounts/account-a',b,'account-backfill-001'),r);assert.equal((await db.query("SELECT count(*)::int n FROM product_operations WHERE action='account_xiaohongshu_backfill'")).rows[0].n,1);});
 await check('second backfill with new key is rejected',()=>assert.rejects(call('PATCH','accounts/account-a',{xiaohongshu_id:'Synthetic456'}),error('already_recorded')));
 await check('suspension respects expected_status and creates one operation on replay',async()=>{const b={status:'suspended',expected_status:'active',reason:'合成停用'};await call('PATCH','accounts/account-a',b,'account-suspend-001');await call('PATCH','accounts/account-a',b,'account-suspend-001');assert.equal((await read('accounts/account-a')).product_status,'suspended');assert.equal((await db.query("SELECT count(*)::int n FROM product_operations WHERE action='account_suspend'")).rows[0].n,1);});
 await check('stale expected_status conflicts without mutation',()=>assert.rejects(call('PATCH','accounts/account-a',{status:'active',expected_status:'active',reason:''}),error('status_conflict')));
 await check('activation reads back authoritative status',async()=>{await call('PATCH','accounts/account-a',{status:'active',expected_status:'suspended',reason:''});assert.equal((await read('accounts/account-a')).product_status,'active');});
 await check('cross tenant account reads and writes are rejected',async()=>{for(const method of ['GET','PATCH'])await assert.rejects(call(method,'accounts/account-a',method==='GET'?undefined:{status:'suspended',reason:'forbidden'},undefined,{...actor,tenant_id:'tenant-b'}),error('not_found'));});
 await check('non operator identity cannot access accounts',()=>assert.rejects(read('accounts',{id:'limited',role:'user',tenant_id:'tenant-a'}),error('forbidden')));
 await check('old detail keeps daily records and operation history',async()=>{await db.query("INSERT INTO account_activity_days(account_id,day,active_ms) VALUES('account-a','2026-11-29',60000)");const r=await read('accounts/account-a');assert.equal(r.days[0].active_ms,60000);assert.equal(r.actions.length,3);});
 await check('CSV retains old columns and filters',async()=>{const r=await read('accounts/export?q=合成旧账号');assert.ok(r.csv.includes('合成旧账号'));assert.ok(r.csv.includes('累计在线分钟'));assert.ok(!r.csv.includes('account-b'));assert.ok(!r.csv.includes('account-c'));});
 await check('batch suspend replays one audit per selected account and skips inaccessible rows',async()=>{const b={ids:['account-a','account-b'],reason:'合成批量停用'};const r=await call('POST','accounts/batch-suspend',b,'account-batch-001');assert.equal(r.succeeded,1);assert.equal(r.skipped,1);assert.deepEqual(await call('POST','accounts/batch-suspend',b,'account-batch-001'),r);assert.equal((await read('accounts/account-a')).product_status,'suspended');assert.equal((await db.query("SELECT count(*)::int n FROM product_operations WHERE action='account_suspend'")).rows[0].n,2);});
 await check('batch same key with changed body conflicts instead of reapplying',()=>assert.rejects(call('POST','accounts/batch-suspend',{ids:['account-a'],reason:'changed'},'account-batch-001'),error('idempotency_conflict')));
 await check('batch rejects more than 200 account IDs before execution',()=>assert.rejects(call('POST','accounts/batch-suspend',{ids:Array.from({length:201},(_,i)=>'synthetic-'+i),reason:'too many'}),error('invalid_batch')));
 await check('daily activity pagination retains old before cursor and never fabricates missing days',async()=>{await db.query("INSERT INTO account_activity_days(account_id,day,active_ms) SELECT 'account-a',date '2026-01-01'+n,1000 FROM generate_series(0,91) n");const first=await read('accounts/account-a');assert.equal(first.days.length,90);assert.ok(first.next_day);const more=await read('accounts/account-a?before='+first.next_day);assert.equal(more.days.length,3);assert.equal(more.next_day,null);assert.ok(more.days.every(row=>row.day<first.next_day));});
 writeFileSync(`${root}/.runtime/business-v0-local/shared-accounts-contract-verification.json`,JSON.stringify({at:new Date().toISOString(),passed:results.length,results,isolation:'synthetic fixtures in random product/billing schemas in verified local v0 database, both dropped'},null,2)+'\n');
 console.log(JSON.stringify({passed:results.length,results}));
} finally {clearInterval(service.dashboardSampler);await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await db.query(`DROP SCHEMA IF EXISTS "${billingSchema}" CASCADE`);await db.pool.end();}
