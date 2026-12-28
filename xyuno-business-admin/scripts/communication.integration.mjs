import test from 'node:test';
import assert from 'node:assert/strict';
import { endpointFixture } from '../../xyuno-backend/services/xinyuzhou-api/tests/helpers/endpoint-fixture.mjs';
import { localCaseDatabase } from '../../xyuno-backend/services/xinyuzhou-api/tests/helpers/case-split-postgres.ts';
import { v1BackendPath, v1BusinessProxyKey } from '../src/live/infra/proxy-routes.ts';

// The Business databases are created by the case-archive helper and dropped when the fixture closes.
// Needs the production build (`bun run build`); the admin-auth service is replaced by the stand-in below, while every
// product request still goes through the real Business Admin, which decides whether the management token is accepted.
const distribution = '../dist';
const adminAuthPath = '/api/v1/admin-auth/';
function adminAuthStandIn(pathname, method) {
  const envelope = data => Response.json({ code: 'ok', message: 'ok', data });
  if (pathname === adminAuthPath + 'login/token' && method === 'POST')
    return req => req.json().then(({ token }) => envelope({ session_token: token, expires_at: new Date(Date.now() + 3600_000).toISOString() }));
  if (pathname === adminAuthPath + 'me' && method === 'POST') return () => envelope({ session_token: null });
  if (pathname === adminAuthPath + 'me' && method === 'GET')
    return () => envelope({ principal: { id: 'tenant-a', role: 'admin' }, login_method: 'token' });
}
test('browser → Business Admin → Client: committed writes survive invalid and lost replies', async t => {
  assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS, '1');
  assert.ok(!process.env.XYUNO_ENDPOINT_DATA_SEED && !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE && !process.env.XYUNO_CASE_TEMPLATE, 'Requires fresh empty databases');
  const { chromium } = await import(process.env.PLAYWRIGHT_CORE_MODULE || 'playwright-core');
  const f = await endpointFixture(t, 'browser_communication', { caseArchive: true, separateAdminDatabase: true, secondAdminPeer: true, createTestDatabase: localCaseDatabase });
  assert.equal(f.databaseFixture.adminDatabase, 'independent-empty-database');
  const ui = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      const { pathname, search } = new URL(req.url);
      // Same mapping as the dev proxy and Nginx: browser /api/v1/{product,...} -> backend /admin/v1/*.
      const stand = adminAuthStandIn(pathname, req.method);
      if (stand) return stand(req);
      if (new RegExp(v1BusinessProxyKey).test(pathname)) return fetch(new Request(f.adminBase + v1BackendPath(pathname) + search, req));
      const asset = /^\/assets\/[\w.-]+$/.test(pathname) ? pathname : '/index.html';
      return new Response(Bun.file(new URL(distribution + asset, import.meta.url)));
    },
  });
  t.after(() => ui.stop(true));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(new URL('/', ui.url).href);
  await page.getByRole('button', { name: 'Token 登录', exact: true }).click();
  const login = page.getByRole('button', { name: '登录', exact: true });
  await page.locator('input').fill('invalid-fixture-token');
  const denial = page.waitForResponse(r => r.url().includes('/api/v1/product/overview'));
  await login.click();
  assert.equal((await denial).status(), 401);
  await page.locator('input').fill(f.token('dealer'));
  await login.click();
  // The signed-in session lives in memory only, so open the exchange-code page through the navigation instead of reloading.
  await page.getByRole('button', { name: '商品与活动', exact: true }).click();
  await page.locator('a[href="/cdk"]').click();
  await page.getByRole('button', { name: '生成兑换码', exact: true }).waitFor();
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
      assert.equal(await dialog.getByLabel('每码兑换积分').isDisabled(), true);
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
