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
const { ProductService } = await import(`${legacy}/services/xinyuzhou-api/backend/product/service.mjs`);
const meta = JSON.parse(readFileSync(`${root}/.runtime/business-v0-local/metadata.json`));
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname, 'localhost');
assert.match(dsn.searchParams.get('host'), /^\/private\/tmp\/xyuno-admin-pg-/);
assert.match(meta.database, /^xyuno_v0_readonly_[a-f0-9]{12}$/);
dsn.pathname = '/' + meta.database;
const schema = 'shared_ops_' + randomBytes(6).toString('hex');
const billingSchema = schema + '_billing';
const db = new Database(dsn.href, schema, 3);
const billing = new BillingService(db, {schema:billingSchema});
const service = new ProductService(db, {billing});
const actor={id:'operator-a',role:'dealer',tenant_id:'tenant-a'};
const results=[];
const check=async(name,fn)=>{await fn();results.push(name);};
const call=(method,path,body,key='shared-'+randomBytes(8).toString('hex'),principal=actor)=>service.adminHandle({actor:principal,method,path:'/admin/v1/product/'+path,body,requestId:key});
const read=(path,principal=actor)=>call('GET',path,undefined,undefined,principal);
const error=code=>e=>e.code===code;
try {
 await db.migrate();await service.migrate();await billing.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('owner-a','tenant-a','owner-a','{}'),('owner-b','tenant-b','owner-b','{}')");
 await db.query("INSERT INTO product_catalog(id,tenant_id,name,kind,price,config) VALUES('catalog-a','tenant-a','合成积分包','credits',1234567,'{\"credits\":2000000}')");
 await db.query("INSERT INTO product_activities(id,tenant_id,title,primary_reward,secondary_reward) VALUES('activity-a','tenant-a','合成活动',1234,5678)");
 await db.query("INSERT INTO product_participations(id,activity_id,account_id) VALUES('participation-a','activity-a','owner-a')");
 await db.query("INSERT INTO product_orders(id,account_id,product_id,snapshot,status) VALUES('order-a','owner-a','catalog-a','{}','paid'),('order-future','owner-a','catalog-a','{}','paid'),('order-refund','owner-a','catalog-a','{}','refunded')");
 await db.query("INSERT INTO product_earnings(id,account_id,order_id,amount,available_at) VALUES('earning-a','owner-a','order-a',1234567,now()-interval '1 day'),('earning-future','owner-a','order-future',25,now()+interval '1 day'),('earning-refund','owner-a','order-refund',25,now()-interval '1 day')");
 await db.query("INSERT INTO product_withdrawals(id,account_id,amount) VALUES('withdrawal-approve','owner-a',456),('withdrawal-reject','owner-a',789)");
 await db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility) VALUES('publication-a','owner-a','character','合成发布作品','{}','public')");
 await check('catalog PATCH preserves old integer price and config',async()=>{const r=await call('PATCH','catalog/catalog-a',{enabled:false},'catalog-shared-001');assert.equal(r.enabled,false);assert.equal(String(r.price),'1234567');assert.equal(r.config.credits,2000000);});
 await check('catalog replay retains one audit and one result',async()=>{assert.equal((await call('PATCH','catalog/catalog-a',{enabled:false},'catalog-shared-001')).enabled,false);assert.equal((await db.query("SELECT count(*)::int n FROM product_admin_requests WHERE request_id='catalog-shared-001'")).rows[0].n,1);});
 await check('same idempotency key with changed body conflicts',()=>assert.rejects(call('PATCH','catalog/catalog-a',{enabled:true},'catalog-shared-001'),error('idempotency_conflict')));
 await check('activity PATCH keeps reward amounts and participants unchanged',async()=>{const r=await call('PATCH','activities/activity-a',{enabled:false});assert.equal(r.enabled,false);assert.equal(String(r.primary_reward),'1234');assert.equal((await db.query('SELECT count(*)::int n FROM product_participations')).rows[0].n,1);});
 await check('cross tenant catalog and activity are denied',async()=>{for(const p of ['catalog/catalog-a','activities/activity-a']) await assert.rejects(call('PATCH',p,{enabled:true},undefined,{...actor,tenant_id:'tenant-b'}),error('not_found'));});
 await check('participation approval keeps shared decision contract',async()=>{const r=await call('POST','participations/participation-a/decision',{status:'approved',reason:''},'participation-shared-001');assert.equal(r.review_status,'approved');});
 await check('participation idempotent replay does not duplicate event',async()=>{const before=(await db.query("SELECT count(*)::int n FROM product_events WHERE kind='activity_reviewed'")).rows[0].n;await call('POST','participations/participation-a/decision',{status:'approved',reason:''},'participation-shared-001');assert.equal((await db.query("SELECT count(*)::int n FROM product_events WHERE kind='activity_reviewed'")).rows[0].n,before);});
 await check('already decided participation rejects a new operation',()=>assert.rejects(call('POST','participations/participation-a/decision',{status:'rejected',reason:'later'}),error('already_decided')));
 await check('earning in observation period cannot settle',()=>assert.rejects(call('POST','earnings/earning-future/settle',{}),error('settlement_not_ready')));
 await check('refunded order cannot settle earnings',()=>assert.rejects(call('POST','earnings/earning-refund/settle',{}),error('invalid_order_state')));
 await check('mature earning uses the real isolated old billing ledger',async()=>{const r=await call('POST','earnings/earning-a/settle',{},'earning-shared-001');assert.equal(r.status,'settled');assert.equal((await billing.wallet({id:'owner-a'})).balance,1234567);});
 await check('settlement replay never credits twice',async()=>{await call('POST','earnings/earning-a/settle',{},'earning-shared-001');assert.equal((await billing.wallet({id:'owner-a'})).balance,1234567);});
 await check('sandbox withdrawal approval marks completed without real transfer',async()=>{const r=await call('POST','withdrawals/withdrawal-approve/decision',{status:'approved',reason:''});assert.equal(r.status,'completed');assert.equal(r.mode,'sandbox');assert.equal((await billing.wallet({id:'owner-a'})).balance,1234567);});
 await check('sandbox rejection refunds once through old ledger',async()=>{const b={status:'rejected',reason:'合成拒绝'};await call('POST','withdrawals/withdrawal-reject/decision',b,'withdrawal-shared-001');await call('POST','withdrawals/withdrawal-reject/decision',b,'withdrawal-shared-001');assert.equal((await billing.wallet({id:'owner-a'})).balance,1235356);});
 const publication=await read('publications/publication-a');
 await check('publication stale revision rejects without changing visibility',async()=>{await assert.rejects(call('POST','publications/publication-a/takedown',{revision:publication.revision+1,reason:'stale'}),error('revision_conflict'));assert.equal((await read('publications/publication-a')).visibility,'public');});
 await check('publication takedown carries original revision and reads back moderation',async()=>{await call('POST','publications/publication-a/takedown',{revision:publication.revision,reason:'合成下架'},'publication-shared-001');const r=await read('publications/publication-a');assert.equal(r.visibility,'private');assert.equal(r.moderation_status,'taken_down');});
 await check('publication replay preserves one original result',async()=>{await call('POST','publications/publication-a/takedown',{revision:publication.revision,reason:'合成下架'},'publication-shared-001');assert.equal((await db.query("SELECT count(*)::int n FROM product_admin_requests WHERE request_id='publication-shared-001'")).rows[0].n,1);});
 await check('cross tenant reads and writes never expose selected owner',async()=>{for(const p of ['participations/participation-a','withdrawals/withdrawal-approve','earnings/earning-a','publications/publication-a']) await assert.rejects(read(p,{...actor,tenant_id:'tenant-b'}),error('not_found'));});
 await check('non operator cannot invoke the shared operations boundary',()=>assert.rejects(call('PATCH','catalog/catalog-a',{enabled:true},undefined,{id:'ordinary',role:'user'}),error('forbidden')));
 writeFileSync(`${root}/.runtime/business-v0-local/shared-operations-contract-verification.json`,JSON.stringify({at:new Date().toISOString(),passed:results.length,results,isolation:'synthetic fixtures; random product and billing schemas in verified local v0 database, both dropped'},null,2)+'\n');
 console.log(JSON.stringify({passed:results.length,results}));
} finally {clearInterval(service.dashboardSampler);await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await db.query(`DROP SCHEMA IF EXISTS "${billingSchema}" CASCADE`);await db.pool.end();}
