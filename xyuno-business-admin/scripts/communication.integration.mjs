import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';
import assert from 'node:assert/strict';
import { endpointFixture } from '../../xyuno-backend/services/xinyuzhou-api/tests/helpers/endpoint-fixture.mjs';
import { v1BackendPath, v1BusinessProxyKey } from '../src/live/infra/proxy-routes.ts';

// Use template0 and unique names. Only the databases created by this invocation are removed.
function localTestDatabase() {
  const host = '/tmp', port = 5432, user = userInfo().username;
  const database = 'xyuno_comm_' + randomUUID().replaceAll('-', '');
  const sql = statement => execFileSync('psql', ['-X', '-w', '-h', host, '-p', String(port),
    '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', statement], {stdio: 'pipe'});
  sql('CREATE DATABASE ' + database + ' TEMPLATE template0');
  return {config: {host, port, user, database}, close: () => sql('DROP DATABASE ' + database + ' WITH (FORCE)')};
}

test('browser → Business Admin → Client: committed writes survive invalid and lost replies', async t => {
  assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS, '1');
  assert.ok(!process.env.XYUNO_ENDPOINT_DATA_SEED && !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE, 'Requires fresh empty databases');
  const { chromium } = await import(process.env.PLAYWRIGHT_CORE_MODULE || 'playwright-core');
  const f = await endpointFixture(t, 'browser_communication', { separateAdminDatabase: true, secondAdminPeer: true, createTestDatabase: localTestDatabase });
  assert.equal(f.databaseFixture.adminDatabase, 'independent-empty-database');
  const ui = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      const { pathname, search } = new URL(req.url);
      // Same mapping as the dev proxy and Nginx: browser /api/v1/{product,...} -> backend /admin/v1/*.
      if (new RegExp(v1BusinessProxyKey).test(pathname)) return fetch(new Request(f.adminBase + v1BackendPath(pathname) + search, req));
      const asset = /^\/assets\/[\w.-]+$/.test(pathname) ? pathname : '/index.html';
      return new Response(Bun.file(new URL('../dist' + asset, import.meta.url)));
    },
  });
  t.after(() => ui.stop(true));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(new URL('/cdk', ui.url).href);
  const login = page.getByRole('button', { name: '登录', exact: true });
  await page.locator('input').fill('invalid-fixture-token');
  const denial = page.waitForResponse(r => r.url().includes('/api/v1/product/overview'));
  await login.click();
  assert.equal((await denial).status(), 401);
  await page.locator('input').fill(f.token('dealer'));
  await login.click();
  const count = async (sql, args = []) => Number((await f.db.query(sql, args)).rows[0].n);
  const countCodes = () => count('select count(*) n from product_cdk');
  const primary = f.reviewPeer.origin;
  const unauthorized = await fetch(primary + '/internal/v1/business-admin/product/overview');
  assert.equal(unauthorized.status, 401);
  for (const status of [502, 504]) {
    f.reviewPeer.origin = primary;
    const before = await countCodes();
    const hops = [];
    const route = '/internal/v1/business-admin/product/cdk';
    const observe = (req, which) => {
      if (req.method === 'POST' && req.url === route)
        hops.push({ which, key: req.headers['idempotency-key'], parent: req.headers['x-parent-request-id'] });
    };
    const fault = (req, res) => {
      if (req.url !== route || req.method !== 'POST') return;
      observe(req, 'first');
      const end = res.end;
      res.end = function (...args) {
        if (res.statusCode !== 200) return end.apply(this, args);
        if (status === 504) return this; // Leave the response pending until Admin times out.
        res.removeHeader('content-length');
        return end.call(this, '{invalid');
      };
    };
    const second = req => observe(req, 'second');
    f.reviewClient.internal.prependListener('request', fault);
    f.server.internal.on('request', second);
    try {
      await page.getByRole('button', { name: '生成兑换码', exact: true }).click();
      const dialog = page.getByRole('dialog');
      const responseTo = () => page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/product/cdk' && r.request().method() === 'POST');
      const first = responseTo();
      await dialog.getByRole('button', {name:'提交', exact:true}).click();
      const failed = await first;
      assert.equal(failed.status(), status);
      assert.equal((await failed.json()).code, status === 502 ? 'invalid_admin_response' : 'admin_result_unknown');
      assert.equal(await countCodes(), before + 1);
      await dialog.getByText('重试原请求', {exact:true}).waitFor();
      assert.equal(await dialog.locator('input').isDisabled(), true);
      await page.keyboard.press('Escape');
      assert.equal(await dialog.isVisible(), true);
      f.reviewPeer.origin = f.secondClientOrigin;
      const next = responseTo();
      await dialog.getByRole('button', {name:'重试原请求'}).click();
      const success = await next;
      assert.equal(success.status(), 200);
      assert.ok((await success.json()).data.code);
      await dialog.waitFor({state:'hidden'});
      const key = failed.request().headers()['idempotency-key'];
      assert.ok(key);
      assert.equal(success.request().headers()['idempotency-key'], key);
      assert.equal(success.request().postData(), failed.request().postData());
      assert.deepEqual(hops.map(h => [h.which, h.key]), [['first',key], ['second',key]]);
      assert.ok(hops.every(h => h.parent));
      assert.equal(hops[0].parent, failed.headers()['x-request-id']);
      assert.equal(hops[1].parent, success.headers()['x-request-id']);
      const changed = await page.request.post(new URL('/api/v1/product/cdk', ui.url).href, {
        headers: {Authorization: 'Bearer ' + f.token('dealer'), 'Idempotency-Key': key},
        data: {...failed.request().postDataJSON(), amount: 1},
      });
      assert.equal(changed.status(), 409);
      assert.equal((await changed.json()).code, 'idempotency_conflict');
      assert.notEqual(hops[0].parent, hops[1].parent);
      assert.equal(await countCodes(), before + 1);
      assert.equal(await count('select count(*) n from product_admin_requests where request_id=$1', [key]), 1);
      console.info(status, '→ 200; two correlated HTTP attempts, one code and one replay record');
    } finally {
      f.reviewClient.internal.off('request', fault);
      f.server.internal.off('request', second);
    }
  }
});
