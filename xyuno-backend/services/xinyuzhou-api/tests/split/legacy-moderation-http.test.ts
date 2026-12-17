import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApiRouter, type ApiDependencies } from '../../src/api/router.js';
import { createHttpApp } from '../../src/api/http-app.js';
import { BusinessError } from '../../src/api/errors.js';
import { legacyModerationReport, parseLegacyModerationTemplates } from '../../src/business/moderation/legacy-report.js';
import { LegacyModerationTokenService } from '../../src/business/moderation/legacy-token.js';

test('Client moderation authenticates and authorizes token/report; browser reports cannot detect or charge', async t => {
  let enabled = true, issues = 0, reports = 0, enforced = 0;
  const credentials = { AccessKeyId: 'fixture-id', AccessKeySecret: 'fixture-secret', SecurityToken: 'fixture-token', Expiration: '2099-01-01T00:00:00Z' };
  const tokens = new LegacyModerationTokenService({ configured: () => enabled, issue: async () => { issues++; return credentials; } });
  const route = createApiRouter({
    ready: Promise.resolve(), email: null,
    identity: { authenticate: async req => {
      const key = req.headers.authorization;
      if (!['Bearer allowed', 'Bearer denied', 'Bearer suspended'].includes(String(key))) throw new BusinessError(401, 'unauthorized', 'Authentication required');
      return { id: key, tenant_id: 'fixture', identityKind: 'local', grants: key === 'Bearer denied' ? [] : ['chat:text'] };
    } },
    product: { routes: [], enforcesRequestAccess: () => false, enforce: async account => {
      enforced++;
      if (account.id === 'Bearer suspended') throw new BusinessError(403, 'account_disabled', 'Disabled');
    } },
    moderation: { get enabled() { return tokens.enabled; }, token: account => tokens.token(account), report: async body => {
      reports++;
      try { return await legacyModerationReport(body, async () => parseLegacyModerationTemplates()); }
      catch { throw new BusinessError(400, 'invalid_moderation_report', 'Invalid report'); }
    } },
    resources: { route: async () => { throw new BusinessError(404, 'not_found', 'Not found'); } },
    recordRequestUsage: async () => {},
  } as unknown as ApiDependencies);
  const app = createHttpApp({ health: async () => true, route }, error => error instanceof BusinessError
    ? { status: error.status, code: error.code, message: error.message } : undefined, 'client');
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const origin = 'http://127.0.0.1:' + (server.address() as {port:number}).port;
  const call = (path: string, auth = 'allowed', body?: unknown) => fetch(origin + '/api/v1/moderation/' + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json' },
    ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(3000),
  });
  const report = { id: '01234567-89ab-cdef-0123-456789abcdef', mode: 'short-words', segments: [{start: 0, length: 20, riskLevel: 'high', labels: [
    {label: 'violent_weapons', positions: [[2, 8]]}, {label: 'sexual_terms', positions: [[5, 10]]},
  ]}] };
  for (const path of ['token', 'report']) {
    const body = path === 'report' ? report : undefined;
    assert.equal((await call(path, 'missing', body)).status, 401);
    assert.equal((await call(path, 'denied', body)).status, 403);
    assert.equal((await call(path, 'suspended', body)).status, 403);
    enabled = false;
    assert.equal((await call(path, 'allowed', body)).status, 403);
    enabled = true;
  }
  assert.equal(issues, 0); assert.equal(reports, 0);
  const token = await call('token');
  assert.equal(token.status, 200); assert.equal(token.headers.get('cache-control'), 'no-store'); assert.deepEqual(await token.json(), credentials);
  assert.equal((await call('report', 'allowed', {})).status, 400);
  for (const path of ['/api/v1/capabilities', '/api/v1/platform/capabilities']) {
    for (const configured of [true, false]) {
      enabled = configured;
      for (const auth of ['allowed', 'denied']) {
        const response = await fetch(origin + path, {headers: {authorization: 'Bearer ' + auth}});
        assert.equal(response.status, 200);
        assert.equal((await response.json() as {input_moderation:boolean}).input_moderation, configured && auth === 'allowed');
      }
    }
  }
  enabled = true;
  assert.equal((await call('token', 'denied')).status, 403, 'cached credentials for one account cannot authorize another');
  assert.equal(issues, 1);
  const before = issues;
  for (let n = 0; n < 2; n++) {
    const response = await call('report', 'allowed', report);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {ok: true, outcome: 'replaced', replacements: [{start: 2, end: 10, text: '那件物品'}]});
  }
  assert.equal(issues, before, 'repeated diagnostic reports never issue credentials or call a detector');
  const safe = await call('report', 'allowed', {...report, segments: [{start: 0, length: 20, riskLevel: 'none'}]});
  assert.deepEqual(await safe.json(), {ok: true, outcome: 'allowed', replacements: null});
  const failed = await call('report', 'allowed', {...report, segments: [{start: 0, length: 20, failure: 'provider'}]});
  assert.deepEqual(await failed.json(), {ok: true, outcome: 'error', replacements: null});
  assert.ok(enforced > 0);
});
