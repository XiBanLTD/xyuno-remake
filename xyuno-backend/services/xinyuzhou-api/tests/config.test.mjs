import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serviceConfig } from '../src/runtime/config.js';

test('independent service requires explicit database and preserves the configured key path', async () => {
  assert.throws(() => serviceConfig({}), /WEBAPP2_DATABASE_URL/);
  assert.throws(() => serviceConfig({ WEBAPP2_DATABASE_URL: 'postgres://localhost/test' }), /WEBAPP2_SERVICE_TOKEN_FILE/);
  assert.throws(() => serviceConfig({ WEBAPP2_DATABASE_URL: 'postgres://localhost/test', WEBAPP2_SERVICE_TOKEN_FILE: 'relative.token' }), /absolute path/);
  const dir = await mkdtemp(join(tmpdir(), 'xinyuzhou-config-'));
  const key = join(dir, 'service.token');
  await writeFile(key, 'a'.repeat(64) + '\n', { mode: 0o600 });
  try {
    const config = serviceConfig({ WEBAPP2_DATABASE_URL: 'postgres://localhost/test', WEBAPP2_SERVICE_TOKEN_FILE: key, XINYUZHOU_API_PORT: '18085' });
    assert.equal(config.credentialFile, key);
    assert.equal(config.port, 18085);
    const base = { WEBAPP2_DATABASE_URL: 'postgres://localhost/test', WEBAPP2_SERVICE_TOKEN_FILE: key };
    assert.equal(serviceConfig(base).registrationAppId, undefined);
    const invitesOnly = serviceConfig({ ...base, BUSINESS_ADMIN_REGISTRATION_APP_ID: 'pa_local' });
    assert.equal(invitesOnly.registrationAppId, 'pa_local');
    assert.equal(invitesOnly.emailAuth, null);
    assert.throws(() => serviceConfig({ ...base, BUSINESS_ADMIN_REGISTRATION_APP_ID: 'invalid' }), /registration application ID/);
    assert.equal(serviceConfig({ ...base, XINYUZHOU_LEGACY_MODE: 'none' }).legacyMode, 'none');
    assert.equal(serviceConfig({ ...base, XINYUZHOU_LEGACY_DATABASE: '/explicit/legacy.sqlite' }).legacyDatabase, '/explicit/legacy.sqlite');
    assert.throws(() => serviceConfig({ ...base, XINYUZHOU_LEGACY_MODE: 'guess' }));
    assert.throws(() => serviceConfig({ ...base, XINYUZHOU_LEGACY_MODE: 'none', XINYUZHOU_LEGACY_DATABASE: '/explicit/legacy.sqlite' }));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('operations runtime requires its own database URL and only the public registration application ID', () => {
  const env = {
    WEBAPP2_DATABASE_URL: 'postgres://localhost/client',
    WEBAPP2_EMAIL_AUTH_CONFIG_FILE: '/unused/client-only-mail-secret',
    BUSINESS_ADMIN_REGISTRATION_APP_ID: 'pa_operations',
  };
  assert.throws(() => serviceConfig(env, true), /BUSINESS_ADMIN_DATABASE_URL/);
  const config = serviceConfig({ ...env, BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin' }, true);
  assert.equal(config.postgres, 'postgres://localhost/admin');
  assert.equal(config.emailAuth, null);
  assert.equal(config.registrationAppId, 'pa_operations');
});

test('business-admin read timeout defaults to 8 seconds and accepts only integers from 1000 to 60000', () => {
  const env = { BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin' };
  assert.equal(serviceConfig(env, true).readTimeoutMs, 8000);
  assert.equal(serviceConfig({ ...env, BUSINESS_ADMIN_READ_TIMEOUT_MS: '' }, true).readTimeoutMs, 8000);
  assert.equal(serviceConfig({ ...env, BUSINESS_ADMIN_READ_TIMEOUT_MS: '1000' }, true).readTimeoutMs, 1000);
  assert.equal(serviceConfig({ ...env, BUSINESS_ADMIN_READ_TIMEOUT_MS: '60000' }, true).readTimeoutMs, 60000);
  for (const value of ['999', '60001', '1500.5', '8s', '-8000', ' 8000'])
    assert.throws(() => serviceConfig({ ...env, BUSINESS_ADMIN_READ_TIMEOUT_MS: value }, true),
      /BUSINESS_ADMIN_READ_TIMEOUT_MS must be an integer from 1000 to 60000/);
  // Only business-admin reads the setting.
  assert.equal(serviceConfig({ WEBAPP2_DATABASE_URL: 'postgres://localhost/client', WEBAPP2_SERVICE_TOKEN_FILE: new URL(import.meta.url).pathname, BUSINESS_ADMIN_READ_TIMEOUT_MS: '5000' }).readTimeoutMs, undefined);
});

test('business-admin guardrail pool defaults to 4 and accepts only integers from 1 to 32', () => {
  const env = { BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin' };
  assert.equal(serviceConfig(env, true).guardrailPoolMax, 4);
  assert.equal(serviceConfig({ ...env, BUSINESS_ADMIN_GUARDRAIL_POOL_MAX: '' }, true).guardrailPoolMax, 4);
  assert.equal(serviceConfig({ ...env, BUSINESS_ADMIN_GUARDRAIL_POOL_MAX: '1' }, true).guardrailPoolMax, 1);
  assert.equal(serviceConfig({ ...env, BUSINESS_ADMIN_GUARDRAIL_POOL_MAX: '32' }, true).guardrailPoolMax, 32);
  for (const value of ['0', '33', '4.5', '4x', '-1', ' 4'])
    assert.throws(() => serviceConfig({ ...env, BUSINESS_ADMIN_GUARDRAIL_POOL_MAX: value }, true),
      /BUSINESS_ADMIN_GUARDRAIL_POOL_MAX must be an integer from 1 to 32/);
  // Only business-admin reads the setting.
  assert.equal(serviceConfig({ WEBAPP2_DATABASE_URL: 'postgres://localhost/client', WEBAPP2_SERVICE_TOKEN_FILE: new URL(import.meta.url).pathname, BUSINESS_ADMIN_GUARDRAIL_POOL_MAX: '8' }).guardrailPoolMax, undefined);
});

test('case delivery batch defaults to 32 and concurrency to 4, each accepting only integers in range', () => {
  const env = { WEBAPP2_DATABASE_URL: 'postgres://localhost/client', WEBAPP2_SERVICE_TOKEN_FILE: new URL(import.meta.url).pathname };
  const defaults = serviceConfig(env);
  assert.equal(defaults.caseDeliveryBatch, 32);
  assert.equal(defaults.caseDeliveryConcurrency, 4);
  const empty = serviceConfig({ ...env, CASE_DELIVERY_BATCH: '', CASE_DELIVERY_CONCURRENCY: '' });
  assert.equal(empty.caseDeliveryBatch, 32);
  assert.equal(empty.caseDeliveryConcurrency, 4);
  for (const value of ['1', '100']) assert.equal(serviceConfig({ ...env, CASE_DELIVERY_BATCH: value }).caseDeliveryBatch, Number(value));
  for (const value of ['1', '16']) assert.equal(serviceConfig({ ...env, CASE_DELIVERY_CONCURRENCY: value }).caseDeliveryConcurrency, Number(value));
  for (const value of ['0', '101', '4.5', '4x', '-1', ' 4'])
    assert.throws(() => serviceConfig({ ...env, CASE_DELIVERY_BATCH: value }), /CASE_DELIVERY_BATCH must be an integer from 1 to 100/);
  for (const value of ['0', '17', '4.5', '4x', '-1', ' 4'])
    assert.throws(() => serviceConfig({ ...env, CASE_DELIVERY_CONCURRENCY: value }), /CASE_DELIVERY_CONCURRENCY must be an integer from 1 to 16/);
  // business-admin does not run the relay and ignores both settings.
  const admin = serviceConfig({ BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin', CASE_DELIVERY_BATCH: '0', CASE_DELIVERY_CONCURRENCY: '99' }, true);
  assert.equal(admin.caseDeliveryBatch, undefined);
  assert.equal(admin.caseDeliveryConcurrency, undefined);
});
test('management sessions reach the same bootstrap and tenant ownership checks for business and technical APIs', async t => {
  const { AdminAuthorization } = await import('../src/business/auth/admin-authorization.js');
  const { HttpManagementAuthorization } = await import('../src/infrastructure/auth/management-authorization.js');
  const { ModelAuthorization } = await import('../src/infrastructure/inference/model-authorization.js');
  const auth = new AdminAuthorization(new HttpManagementAuthorization('http://management.invalid'));
  const models = new ModelAuthorization('http://management.invalid');
  const bearer = 'Bearer ams-fixture';
  const principal = { id: 'dealer-a', role: 'dealer' };
  let status = 200;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, bearer);
    const {pathname: path, searchParams} = new URL(url);
    if (path === '/api/access') assert.ok(['app-a','app-b'].includes(searchParams.get('application_id')));
    assert.ok(['/api/bootstrap', '/api/access'].includes(path));
    return Response.json(path === '/api/bootstrap' ? {principal} : {applications: [
      {id:'app-a',dealer_id:'dealer-a',disabled:0}, {id:'app-b',dealer_id:'dealer-b',disabled:0}
    ]}, {status});
  });
  const actor = await auth.administrator(bearer);
  assert.equal(actor.tenant_id, 'dealer-a');
  assert.equal((await auth.registration(bearer, actor, 'app-a')).registration_app_id, 'app-a');
  await assert.rejects(auth.registration(bearer, actor, 'app-b'), {kind:'forbidden'});
  assert.deepEqual(await models.authorize(bearer), principal);
  for (const [upstream, kind] of [[401,'unauthorized'], [403,'forbidden'], [503,'unavailable']]) {
    status = upstream;
    const code = {401:'unauthorized',403:'permission_denied',503:'management_unavailable'}[upstream];
    await assert.rejects(auth.registration(bearer, actor, 'app-a'), {kind, code});
    await assert.rejects(auth.administrator(bearer), {kind});
    await assert.rejects(models.authorize(bearer), {kind});
  }
});
test('business-admin user sync rate defaults to 20/3/5000 and accepts only integers in range', () => {
  const env = { BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin' };
  assert.deepEqual(serviceConfig(env, true).userSync, { batch: 20, concurrency: 3, intervalMs: 5000 });
  assert.deepEqual(serviceConfig({ ...env, USER_SYNC_BATCH: '', USER_SYNC_CONCURRENCY: '', USER_SYNC_INTERVAL_MS: '' }, true).userSync, { batch: 20, concurrency: 3, intervalMs: 5000 });
  assert.deepEqual(serviceConfig({ ...env, USER_SYNC_BATCH: '1', USER_SYNC_CONCURRENCY: '1', USER_SYNC_INTERVAL_MS: '1000' }, true).userSync, { batch: 1, concurrency: 1, intervalMs: 1000 });
  assert.deepEqual(serviceConfig({ ...env, USER_SYNC_BATCH: '200', USER_SYNC_CONCURRENCY: '16', USER_SYNC_INTERVAL_MS: '60000' }, true).userSync, { batch: 200, concurrency: 16, intervalMs: 60000 });
  const limits = [['USER_SYNC_BATCH', 1, 200], ['USER_SYNC_CONCURRENCY', 1, 16], ['USER_SYNC_INTERVAL_MS', 1000, 60000]];
  for (const [name, min, max] of limits)
    for (const value of [String(min - 1), String(max + 1), '4.5', '4x', '-1', ' 4'])
      assert.throws(() => serviceConfig({ ...env, [name]: value }, true), new RegExp(`${name} must be an integer from ${min} to ${max}`));
  // Only business-admin reads the settings, so an invalid value does not stop other roles.
  const client = { WEBAPP2_DATABASE_URL: 'postgres://localhost/client', WEBAPP2_SERVICE_TOKEN_FILE: new URL(import.meta.url).pathname };
  assert.equal(serviceConfig({ ...client, USER_SYNC_BATCH: '50', USER_SYNC_CONCURRENCY: '0', USER_SYNC_INTERVAL_MS: '1' }).userSync, undefined);
});
test('business-admin retention days default to 180/7 and accept only integers from 1 to 3650', () => {
  const env = { BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin' };
  assert.deepEqual(serviceConfig(env, true).retention, { auditDays: 180, moderationRequestDays: 7 });
  assert.deepEqual(serviceConfig({ ...env, AUDIT_RETENTION_DAYS: '', MODERATION_REQUEST_RETENTION_DAYS: '' }, true).retention, { auditDays: 180, moderationRequestDays: 7 });
  assert.deepEqual(serviceConfig({ ...env, AUDIT_RETENTION_DAYS: '1', MODERATION_REQUEST_RETENTION_DAYS: '1' }, true).retention, { auditDays: 1, moderationRequestDays: 1 });
  assert.deepEqual(serviceConfig({ ...env, AUDIT_RETENTION_DAYS: '3650', MODERATION_REQUEST_RETENTION_DAYS: '3650' }, true).retention, { auditDays: 3650, moderationRequestDays: 3650 });
  for (const name of ['AUDIT_RETENTION_DAYS', 'MODERATION_REQUEST_RETENTION_DAYS'])
    for (const value of ['0', '3651', '-1', '1.5', '30d', ' 30', 'abc'])
      assert.throws(() => serviceConfig({ ...env, [name]: value }, true), new RegExp(`${name} must be an integer from 1 to 3650`));
  // Only business-admin reads the settings, so an invalid value does not stop other roles.
  const client = { WEBAPP2_DATABASE_URL: 'postgres://localhost/client', WEBAPP2_SERVICE_TOKEN_FILE: new URL(import.meta.url).pathname };
  assert.equal(serviceConfig({ ...client, AUDIT_RETENTION_DAYS: '0', MODERATION_REQUEST_RETENTION_DAYS: 'x' }).retention, undefined);
});
test('business-admin projector idle speed-up reads 5 to 3600 seconds (default 60) and 2000 to 50000 records (default 10000)', () => {
  const env = { BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin' };
  assert.deepEqual(serviceConfig(env, true).projectorIdle, { seconds: 60, max: 10000 });
  assert.deepEqual(serviceConfig({ ...env, AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS: '', AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX: '' }, true).projectorIdle, { seconds: 60, max: 10000 });
  for (const [text, value] of [['5', 5], ['3600', 3600]])
    assert.equal(serviceConfig({ ...env, AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS: text }, true).projectorIdle.seconds, value);
  for (const [text, value] of [['2000', 2000], ['50000', 50000]])
    assert.equal(serviceConfig({ ...env, AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX: text }, true).projectorIdle.max, value);
  for (const value of ['4', '3601', '0', '-5', '5.5', '1m', ' 60', 'abc'])
    assert.throws(() => serviceConfig({ ...env, AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS: value }, true), /AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS must be an integer from 5 to 3600/);
  for (const value of ['1999', '50001', '0', '-2000', '2000.5', '10k', ' 10000', 'abc'])
    assert.throws(() => serviceConfig({ ...env, AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX: value }, true), /AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX must be an integer from 2000 to 50000/);
  // Only business-admin reads the settings, so an invalid value does not stop other roles.
  const client = { WEBAPP2_DATABASE_URL: 'postgres://localhost/client', WEBAPP2_SERVICE_TOKEN_FILE: new URL(import.meta.url).pathname };
  assert.equal(serviceConfig({ ...client, AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS: '1', AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX: 'x' }).projectorIdle, undefined);
});
test('business-admin audit dashboard total cap defaults to 10000, accepts 0 or 1000 to 1000000', () => {
  const env = { BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin' };
  assert.equal(serviceConfig(env, true).dashboardTotalCap, 10000);
  assert.equal(serviceConfig({ ...env, AUDIT_DASHBOARD_TOTAL_CAP: '' }, true).dashboardTotalCap, 10000);
  for (const [text, value] of [['0', 0], ['1000', 1000], ['10000', 10000], ['1000000', 1000000]])
    assert.equal(serviceConfig({ ...env, AUDIT_DASHBOARD_TOTAL_CAP: text }, true).dashboardTotalCap, value);
  for (const value of ['1', '999', '1000001', '-1', '1000.5', '10k', ' 5000', 'abc'])
    assert.throws(() => serviceConfig({ ...env, AUDIT_DASHBOARD_TOTAL_CAP: value }, true), /AUDIT_DASHBOARD_TOTAL_CAP must be 0 or an integer from 1000 to 1000000/);
  // Only business-admin reads the setting, so an invalid value does not stop other roles.
  const client = { WEBAPP2_DATABASE_URL: 'postgres://localhost/client', WEBAPP2_SERVICE_TOKEN_FILE: new URL(import.meta.url).pathname };
  assert.equal(serviceConfig({ ...client, AUDIT_DASHBOARD_TOTAL_CAP: 'x' }).dashboardTotalCap, undefined);
});
test('business-admin user audit force-legacy switch is 0 or 1, unset reads the pre-aggregation, anything else stops startup', () => {
  const env = { BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/admin' };
  assert.equal(serviceConfig(env, true).auditUsersForceLegacy, false);
  assert.equal(serviceConfig({ ...env, AUDIT_USERS_FORCE_LEGACY: '' }, true).auditUsersForceLegacy, false);
  assert.equal(serviceConfig({ ...env, AUDIT_USERS_FORCE_LEGACY: '0' }, true).auditUsersForceLegacy, false);
  assert.equal(serviceConfig({ ...env, AUDIT_USERS_FORCE_LEGACY: '1' }, true).auditUsersForceLegacy, true);
  for (const value of ['2', '-1', 'true', 'false', 'yes', ' 1', '1 ', '01', 'on', '1.0'])
    assert.throws(() => serviceConfig({ ...env, AUDIT_USERS_FORCE_LEGACY: value }, true), /AUDIT_USERS_FORCE_LEGACY must be 0 or 1/);
  // Only business-admin reads the setting, so an invalid value does not stop other roles.
  const client = { WEBAPP2_DATABASE_URL: 'postgres://localhost/client', WEBAPP2_SERVICE_TOKEN_FILE: new URL(import.meta.url).pathname };
  assert.equal(serviceConfig({ ...client, AUDIT_USERS_FORCE_LEGACY: 'x' }).auditUsersForceLegacy, undefined);
});
