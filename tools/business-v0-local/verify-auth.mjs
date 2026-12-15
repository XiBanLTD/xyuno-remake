// Genuine Python -> unchanged legacy Node -> current Vite proxy acceptance.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const dir = `${root}/.runtime/business-v0-local`;
const meta = JSON.parse(readFileSync(`${dir}/baseline-metadata.json`));
assert.equal(meta.controlPlane, 'legacy-python');
assert.equal(meta.api, 'http://127.0.0.1:18084');
assert.equal(meta.auth, 'http://127.0.0.1:19190');
const admin = readFileSync(`${dir}/admin.token`, 'utf8').trim();
const results = [];
async function call(name, base, path, token, expected = 200, body, method = body ? 'POST' : 'GET') {
  const started = performance.now();
  const response = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': 'auth-' + randomBytes(12).toString('hex') } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await response.json();
  results.push({ name, status: response.status, expected, passed: response.status === expected, elapsedMs: Math.round(performance.now() - started) });
  assert.equal(response.status, expected, `${name}: ${JSON.stringify(value)}`);
  return value;
}
const python = (name, token, expected = 200, body) => call(name, meta.auth, body ? '/api/access' : '/api/bootstrap', token, expected, body);
const node = (name, token, expected = 200, path = 'session', body) => call(name, meta.api, '/admin/v1/product/' + path, token, expected, body);
const proxy = (name, token, expected = 200, path = 'product/session') => call(name, 'http://127.0.0.1:5175', '/business-targets/v0/' + path, token, expected);
const created = [];
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname, 'localhost'); assert.match(dsn.searchParams.get('host'), /^\/private\/tmp\/xyuno-admin-pg-/); assert.match(meta.database, /^xyuno_v0_readonly_[a-f0-9]{12}$/); dsn.pathname = '/' + meta.database;
const { Client } = createRequire(`${root}/xyuno-backend/services/xinyuzhou-api/package.json`)('pg');
const db = new Client({ connectionString: dsn.href }); await db.connect();
const run = 'auth_' + randomBytes(6).toString('hex');
try {
  const bootstrap = await python('Python root authenticates', admin); assert.equal(bootstrap.principal.id, 'root'); assert.equal(bootstrap.local_fixture, undefined);
  await node('Node real Python root session', admin);
  await proxy('Vite real Python bootstrap', admin, 200, 'auth/bootstrap');
  await proxy('Vite legacy Node session', admin);
  for (const token of [undefined, 'invalid-local-management-token']) {
    await python('Python missing/invalid token', token, 401);
    await node('Node missing/invalid token', token, 401);
    await proxy('Vite missing/invalid token', token, 401);
  }
  for (const suffix of ['own', 'other']) {
    const dealer = await python('Issue real dealer ' + suffix, admin, 200, { action: 'create_dealer', name: '[本地认证验证] ' + run + suffix });
    created.push(dealer);
  }
  const [own, other] = created;
  const ownBootstrap = await python('Python dealer authenticates', own.issued_login); assert.equal(ownBootstrap.principal.role, 'dealer');
  const session = await node('Node dealer identity and tenant fallback', own.issued_login); assert.equal(session.role, 'dealer');
  await proxy('Vite real dealer session', own.issued_login);
  await python('Dealer cannot create dealer', own.issued_login, 403, { action: 'create_dealer', name: 'denied' });
  const account = 'acct_' + run;
  await db.query(`INSERT INTO webapp2.accounts(id,tenant_id,upstream_user_id,display,registration_source) VALUES($1,$2,$1,$3,'invitation')`, [account, own.dealer_id, JSON.stringify({ name: '[本地认证验证] ' + run })]);
  const device = JSON.parse(execFileSync('python3', [`${root}/tools/business-v0-local/issue-device-key.py`], { env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' }));
  await python('Real device SK cannot authenticate console', device.issued_sk, 401);
  await node('Real device SK cannot authenticate Node admin', device.issued_sk, 401);
  await proxy('Real device SK cannot authenticate Vite admin', device.issued_sk, 401);
  await python('Unsupported local access action blocked', admin, 405, { action: 'create_application', name: 'blocked' });
  await node('Dealer own tenant account', own.issued_login, 200, 'accounts/' + account);
  await node('Dealer foreign tenant account hidden', other.issued_login, 404, 'accounts/' + account);
  await proxy('Vite foreign tenant account hidden', other.issued_login, 404, 'product/accounts/' + account);
  const accounts = await proxy('Vite own tenant list', own.issued_login, 200, 'product/accounts');
  assert.ok(accounts.items.some(a => a.id === account));
  const foreign = await proxy('Vite foreign tenant list', other.issued_login, 200, 'product/accounts');
  assert.ok(!foreign.items.some(a => a.id === account));
  const write = (name, token, path, body, status = 200) => call(name, 'http://127.0.0.1:5175', '/business-targets/v0/product/' + path, token, status, body, 'PATCH');
  await write('Real dealer own account suspend via Vite', own.issued_login, 'accounts/' + account, { status: 'suspended', expected_status: 'active', reason: '[本地真实认证] 停用权限验证' });
  await write('Real dealer foreign account write hidden via Vite', other.issued_login, 'accounts/' + account, { status: 'active', expected_status: 'suspended' }, 404);
  await write('Real dealer own account restore via Vite', own.issued_login, 'accounts/' + account, { status: 'active', expected_status: 'suspended' });
  const work = 'work_' + run, publication = 'pub_' + run, review = 'review_' + run;
  const snapshot = { name: '[本地真实认证] 审核权限', kind: 'character', content: { name: '[本地真实认证]', introduction: '独立合成记录' } };
  await db.query("INSERT INTO webapp2.personal_works(id,account_id,kind,name,content) VALUES($1,$2,'character',$3,$4)", [work, account, snapshot.name, snapshot.content]);
  await db.query("INSERT INTO webapp2.shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status) VALUES($1,$2,$3,'character',$4,$5,'private','pending')", [publication, account, work, snapshot.name, snapshot.content]);
  await db.query("INSERT INTO webapp2.product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility) VALUES($1,$2,$3,$4,0,$5,'public')", [review, account, work, publication, snapshot]);
  const decision = { status: 'rejected', reason: '[本地真实认证] 权限验证', age_rating: 'general' };
  await call('Real dealer foreign direct review decision blocked via Vite', 'http://127.0.0.1:5175', '/business-targets/v0/product/reviews/' + review + '/decision', other.issued_login, 403, decision);
  await call('Real dealer own direct review decision blocked via Vite', 'http://127.0.0.1:5175', '/business-targets/v0/product/reviews/' + review + '/decision', own.issued_login, 403, decision);
  assert.equal((await db.query('SELECT status FROM webapp2.product_reviews WHERE id=$1', [review])).rows[0].status, 'pending');
  const operator = readFileSync(`${dir}/restricted-admin.token`, 'utf8').trim();
  const restricted = await node('Native Node operator remains review-only', operator);
  assert.equal(restricted.access, 'review_tickets');
  await node('Native operator reviews allowed', operator, 200, 'reviews');
  await node('Native operator accounts denied', operator, 403, 'accounts');
  await proxy('Native operator accounts denied via Vite', operator, 403, 'product/accounts');
  await python('Root disables dealer', admin, 200, { action: 'disable_dealer', dealer_id: own.dealer_id, disabled: true });
  await python('Disabled token rejected Python', own.issued_login, 401); await node('Disabled token rejected Node immediately', own.issued_login, 401); await proxy('Disabled token rejected Vite immediately', own.issued_login, 401);
  await python('Root restores dealer', admin, 200, { action: 'disable_dealer', dealer_id: own.dealer_id, disabled: false });
  await node('Restored token accepted', own.issued_login);
  const rotated = await python('Root rotates dealer login', admin, 200, { action: 'rotate_login', dealer_id: own.dealer_id });
  await python('Rotated old token rejected Python', own.issued_login, 401); await node('Rotated old token rejected Node immediately', own.issued_login, 401); await proxy('Rotated old token rejected Vite immediately', own.issued_login, 401);
  await proxy('Rotated new token accepted', rotated.issued_login);
  // Set only this test key's expiry in the isolated SQLite DB. No invented
  // expiry API is added to the legacy protocol.
  execFileSync('python3', ['-c', 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("UPDATE access_keys SET expires_at=1 WHERE id=?",(sys.argv[2],)); c.commit()', `${dir}/python-control-plane/audit.sqlite3`, rotated.key_id]);
  await python('Expired key rejected Python', rotated.issued_login, 401); await node('Expired key rejected Node immediately', rotated.issued_login, 401); await proxy('Expired key rejected Vite immediately', rotated.issued_login, 401);
  const active = await python('Issue final active browser dealer token', admin, 200, { action: 'rotate_login', dealer_id: own.dealer_id });
  writeFileSync(`${dir}/dealer.token`, active.issued_login + '\n', { mode: 0o600 });
  const output = { at: new Date().toISOString(), controlPlane: meta.controlPlane, source: meta.controlPlaneSource, results, assertions: ['bootstrap is genuine Python, no local_fixture marker', 'Node identity uses real Python dealer id as tenant', 'own/foreign list and detail isolation', 'disable/restore/rotation/revocation/expiry checked on next sequential request; no auth cache in legacy Node productAdministrator'], browser: { tokenFile: `${dir}/dealer.token`, account, tenant: own.dealer_id }, limitations: ['expiry is controlled isolated SQLite test setup; legacy protocol has no expiry mutation API', 'real Python exposes dealer/superadmin only; no synthetic admin role', 'no production, upstream, or full management feature acceptance'] };
  writeFileSync(`${dir}/auth-verification.json`, JSON.stringify(output, null, 2) + '\n');
  console.log(JSON.stringify(output, null, 2));
} finally { await db.end(); }
