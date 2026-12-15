import { legacyDependencyParent } from './legacy-dependencies.mjs';
import { prepareWorkflowBaseline } from './prepare-baseline.mjs';
// Isolated PostgreSQL verification of the real legacy creator transaction methods.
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
const meta = JSON.parse(readFileSync(`${root}/.runtime/business-v0-local/baseline-metadata.json`));
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname, 'localhost');
assert.match(dsn.searchParams.get('host'), /^\/private\/tmp\/xyuno-admin-pg-/);
assert.match(meta.database, /^xyuno_v0_readonly_[a-f0-9]{12}$/);
dsn.pathname = '/' + meta.database;
const schema = 'creator_contract_' + randomBytes(6).toString('hex');
const db = new Database(dsn.href, schema, 3);
const service = new ProductService(db);
const actor = { id: 'operator-a', role: 'dealer', tenant_id: 'tenant-a' };
const other = { ...actor, id: 'operator-b', tenant_id: 'tenant-b' };
const results = [];
const check = async (name, fn) => { await fn(); results.push(name); };
const call = (body, requestId, principal = actor, creator = 'creator-one') => service.adminHandle({ actor: principal, method: 'POST', path: `/admin/v1/product/creators/${creator}/decision`, body, requestId });
const receipt = (body, requestId, principal = actor) => service.adminHandle({ actor: principal, method: 'GET', path: '/admin/v1/product/creators/creator-one/receipt', url: new URL('http://local/?' + new URLSearchParams({ request_id: requestId, expected_attempt: String(body.expectedAttempt), status: body.status, reason: body.reason })) });
const error = code => err => err.code === code;
try {
  await db.migrate();
  await service.migrate(); await db.query(readFileSync(`${root}/xyuno-backend/legacy-v0/workflows.sql`, 'utf8'));
  // Exercise the pre-contract installation upgrade with a real historical creator row.
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('account-historical','tenant-a','historical-user','{}')");
  await db.query("INSERT INTO product_creators(id,account_id,statement,status,created_at) VALUES('creator-historical','account-historical','历史申请','pending','2020-01-02T03:04:05Z')");
  await db.query('ALTER TABLE product_creators DROP COLUMN attempt_submitted_at');
  await service.migrate(); await db.query(readFileSync(`${root}/xyuno-backend/legacy-v0/workflows.sql`, 'utf8'));
  await check('existing installation backfills submitted time from created_at', async () => {
    const row = (await db.query("SELECT * FROM product_creators WHERE id='creator-historical'")).rows[0];
    assert.equal(row.attempt_submitted_at.toISOString(), '2020-01-02T03:04:05.000Z');
  });
  await service.migrate(); await db.query(readFileSync(`${root}/xyuno-backend/legacy-v0/workflows.sql`, 'utf8'));
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('account-one','tenant-a','user-one','{\"name\":\"合成申请人\"}')");
  const submit = statement => db.transaction(c => service.creatorApplications(c, { account: { id: 'account-one' }, method: 'POST', body: { statement } }));
  let first = await submit('同样材料');
  await db.query("UPDATE product_creators SET id='creator-one' WHERE id=$1", [first.id]);
  await check('first real submission has attempt 1', async () => assert.equal(first.attempt, 1));
  const reject = { status: 'rejected', reason: '补充材料', expectedAttempt: 1 };
  await check('cross tenant decision denied', () => assert.rejects(call(reject, 'creator-cross-0001', other), error('not_found')));
  await check('non operator denied', () => assert.rejects(call(reject, 'creator-role-0001', { id: 'user', role: 'user' }), error('forbidden')));
  const rejected = await call(reject, 'creator-reject-0001');
  await check('review preserves original attempt submitted time', async () => assert.equal(rejected.attempt_submitted_at.toISOString(), first.attempt_submitted_at.toISOString()));
  await check('rejection and exact successful replay', async () => { assert.equal(rejected.status, 'rejected'); assert.deepEqual(await call(reject, 'creator-reject-0001'), JSON.parse(JSON.stringify(rejected))); });
  await check('same key different payload conflicts', () => assert.rejects(call({ ...reject, reason: '不同' }, 'creator-reject-0001'), error('idempotency_conflict')));
  await check('receipt recovers lost response without second execution', async () => { const value = await receipt(reject, 'creator-reject-0001'); assert.equal(value.found, true); assert.equal(value.result.id, 'creator-one'); assert.equal(value.result.attempt, 1); });
  await check('receipt payload mismatch conflicts', () => assert.rejects(receipt({ ...reject, reason: '不同' }, 'creator-reject-0001'), error('idempotency_conflict')));
  await check('receipt cannot cross tenant', () => assert.rejects(receipt(reject, 'creator-reject-0001', other), error('not_found')));
  await check('another actor cannot claim receipt', async () => assert.deepEqual(await receipt(reject, 'creator-reject-0001', { ...actor, id: 'new-operator' }), { found: false }));
  await check('missing receipt remains unproven', async () => assert.deepEqual(await receipt(reject, 'creator-missing-0001'), { found: false }));
  // Give the previous round an unmistakably older submission timestamp.
  await db.query("UPDATE product_creators SET attempt_submitted_at='2020-01-02T03:04:05Z' WHERE id='creator-one'");
  const second = await submit('同样材料');
  await check('resubmission sets a new stable attempt submitted time', async () => {
    assert.notEqual(second.attempt_submitted_at.toISOString(), '2020-01-02T03:04:05.000Z');
    assert.equal(second.attempt_submitted_at.toISOString(), second.updated_at.toISOString());
  });
  await check('identical-material resubmission reuses id and advances attempt', async () => { assert.equal(second.id, 'creator-one'); assert.equal(second.attempt, 2); });
  await check('old round cannot approve resubmitted pending row', () => assert.rejects(call({ status: 'approved', reason: '', expectedAttempt: 1 }, 'creator-stale-0001'), error('attempt_conflict')));
  await check('old round success receipt remains queryable after resubmission', async () => assert.equal((await receipt(reject, 'creator-reject-0001')).result.attempt, 1));
  await check('new round approves without changing attempt submitted time', async () => {
    const result = await call({ status: 'approved', reason: '', expectedAttempt: 2 }, 'creator-approve-0002');
    assert.equal(result.status, 'approved');
    assert.equal(result.attempt_submitted_at.toISOString(), second.attempt_submitted_at.toISOString());
  });
  await check('old direct decision remains compatible without expectedAttempt', async () => { await db.query("UPDATE product_creators SET status='pending' WHERE id='creator-one'"); assert.equal((await call({ status: 'rejected', reason: '旧界面' }, 'creator-direct-0003')).status, 'rejected'); });
  await check('audit and event commit exactly once for three decisions', async () => { assert.equal((await db.query('SELECT count(*)::int AS n FROM product_operations')).rows[0].n, 3); assert.equal((await db.query("SELECT count(*)::int AS n FROM product_events WHERE kind='creator_reviewed'")).rows[0].n, 3); });
  writeFileSync(`${root}/.runtime/business-v0-local/creator-contract-verification.json`, JSON.stringify({ at: new Date().toISOString(), results, count: results.length, source: `${legacy}/services/xinyuzhou-api/backend/product/operations.mjs`, isolation: 'random schema in verified local v0 database; dropped after test' }, null, 2) + '\n');
  console.log(JSON.stringify({ passed: results.length, results }));
} finally {
  clearInterval(service.dashboardSampler);
  await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.pool.end();
}
