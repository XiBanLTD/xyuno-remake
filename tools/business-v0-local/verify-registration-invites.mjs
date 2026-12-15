import { legacyDependencyParent } from './legacy-dependencies.mjs';
import { prepareWorkflowBaseline } from './prepare-baseline.mjs';
// Real fixed-baseline invitation transactions; no mail or provisioning traffic.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const legacy = prepareWorkflowBaseline();
const deps = createRequire(`${root}/xyuno-backend/services/xinyuzhou-api/package.json`);
const exports = JSON.parse(readFileSync(`${legacy}/packages/xinyuzhou-contracts/package.json`)).exports;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@xinyuzhou/contracts' || specifier.startsWith('@xinyuzhou/contracts/')) {
    const key = specifier === '@xinyuzhou/contracts' ? '.' : `.${specifier.slice('@xinyuzhou/contracts'.length)}`;
    return { url: pathToFileURL(`${legacy}/packages/xinyuzhou-contracts/${exports[key]}`).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith(pathToFileURL(legacy + '/').href) && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'))
    return next(specifier, { ...context, parentURL: legacyDependencyParent(legacy, context.parentURL) });
  return next(specifier, context);
} });
const { Database } = await import(`${legacy}/services/xinyuzhou-api/backend/db/database.mjs`);
const { ProductService } = await import(`${legacy}/services/xinyuzhou-api/backend/product/service.mjs`);
const { EmailAuth } = await import(`${legacy}/services/xinyuzhou-api/backend/auth/email.mjs`);
const { localEmailAuthConfig } = await import('./email-auth.mjs');
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname, 'localhost');
assert.match(dsn.searchParams.get('host'), /^\/private\/tmp\/xyuno-admin-pg-/);
const schema = 'registration_contract_' + randomBytes(6).toString('hex');
const db = new Database(dsn.href, schema, 2);
const config = localEmailAuthConfig({origin:'http://127.0.0.1:18084',management:'http://127.0.0.1:19190'});
const product = new ProductService(db);
const auth = new EmailAuth(db, {token:'local-contract-only'}, config);
const actor = {id:'local-registration-root',role:'superadmin'};
const path = '/admin/v1/product/registration-invites';
const call = (method, route, body, requestId, principal=actor) => auth.adminHandle({actor:principal,method,path:route,url:new URL('http://127.0.0.1'+route),body,requestId});
let migrated = false;
try {
  await db.migrate(); migrated = true;
  await product.migrate();
  await db.query(readFileSync(`${root}/xyuno-backend/legacy-v0/workflows.sql`, 'utf8'));
  await auth.migrate();
  const created = await call('POST',path,{count:2},'local-create-invites');
  assert.equal(created.items.length,2);
  // Fresh PostgreSQL timestamps are Dates; stored JSON receipts replay strings.
  // Compare the HTTP JSON representation used by the management page.
  assert.deepEqual(JSON.parse(JSON.stringify(await call('POST',path,{count:2},'local-create-invites'))), JSON.parse(JSON.stringify(created)));
  await assert.rejects(call('POST',path,{count:3},'local-create-invites'), e=>e.code==='idempotency_conflict');
  const first=created.items[0];
  const paused=await call('PATCH',path+'/'+first.id,{revision:first.revision,state:'paused'},'local-pause-invite');
  assert.equal(paused.state,'paused');
  await assert.rejects(call('PATCH',path+'/'+first.id,{revision:first.revision,state:'active'},'local-stale-invite'), e=>e.code==='revision_conflict');
  const deleted=await call('DELETE',path+'/'+first.id,{revision:paused.revision},'local-delete-invite');
  assert.equal(deleted.state,'deleted');
  await assert.rejects(call('PATCH',path+'/'+first.id,{revision:deleted.revision,state:'active'},'local-revive-invite'), e=>e.code==='invite_deleted');
  await assert.rejects(call('GET',path,null,null,{id:'foreign',role:'dealer',registration_app_id:'pa_foreign'}), e=>e.code==='permission_denied');
  assert.equal((await call('GET',path)).items.length,2);
  console.log(JSON.stringify({status:'pass',checks:['create','same-key replay','different-content conflict','pause','revision conflict','delete','tombstone','app ownership','authoritative read'],source:legacy,mail_delivery:'disabled',external_provisioning:'disabled'}));
} catch(error) {
  console.error(JSON.stringify({status:'error',phase:migrated?'legacy invitation transactions':'isolated PostgreSQL startup',code:error.code||error.constructor.name}));
  process.exitCode=1;
} finally {
  clearInterval(product.dashboardSampler);
  if(migrated) await db.query(`DROP SCHEMA "${schema}" CASCADE`);
  await db.pool.end();
}
