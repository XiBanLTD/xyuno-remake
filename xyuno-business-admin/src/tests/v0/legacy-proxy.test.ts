// @vitest-environment node
import { createServer as createHttpServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createServer, type UserConfigFnObject, type ViteDevServer } from 'vite';
import config from '../../../vite.config';

type Hit = { method: string; path: string; cookie?: string; body: string; idempotency?: string };
const hits: Hit[][] = [[], [], [], [], []];
const upstreams: Server[] = [];
const envKeys = ['BUSINESS_ADMIN_V0_API_TARGET', 'BUSINESS_ADMIN_V0_AUTH_TARGET', 'BUSINESS_ADMIN_API_TARGET', 'BUSINESS_ADMIN_AUTH_TARGET', 'BUSINESS_ADMIN_V0_WORKFLOW_TARGET'] as const;
const originalEnv = envKeys.map(key => process.env[key]);
let vite: ViteDevServer;
let port: number;
let cacheDir: string;

function send(path: string, method = 'GET', body?: string) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: {
      cookie: 'local_session=must-not-reach-v0', 'content-type': 'application/json',
      'idempotency-key': 'proxy-verification-key', ...(body ? { 'content-length': Buffer.byteLength(body) } : {}),
    } }, res => {
      let text = '';
      res.setEncoding('utf8').on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

beforeAll(async () => {
  for (let index = 0; index < envKeys.length; index++) {
    const upstream = createHttpServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      hits[index].push({ method: req.method!, path: req.url!, cookie: req.headers.cookie, body, idempotency: req.headers['idempotency-key'] as string });
      if (req.url === '/admin/v1/product/accounts/disconnect') return req.socket.destroy();
      res.setHeader('set-cookie', 'upstream_session=private');
      res.statusCode = req.url === '/admin/v1/product/accounts/conflict' ? 409 : 200;
      res.end(JSON.stringify({ upstream: index, body }));
    });
    upstreams.push(upstream);
    await new Promise<void>((resolve, reject) => {
      upstream.once('error', reject);
      upstream.listen(0, '127.0.0.1', resolve);
    });
    process.env[envKeys[index]] = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  }
  const resolved = (config as UserConfigFnObject)({ mode: 'test', command: 'serve' });
  cacheDir = await mkdtemp(join(tmpdir(), 'xyuno-proxy-test-'));
  vite = await createServer({ ...resolved, configFile: false, cacheDir,
    optimizeDeps: { noDiscovery: true, include: [] }, logLevel: 'silent', server: {
    ...resolved.server, host: '127.0.0.1', port: 0, strictPort: false,
    watch: null, hmr: false,
  } });
  await vite.listen();
  port = (vite.httpServer!.address() as AddressInfo).port;
}, 30_000);

afterAll(async () => {
  await vite?.close();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  await Promise.all(upstreams.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  envKeys.forEach((key, index) => { if (originalEnv[index] === undefined) delete process.env[key]; else process.env[key] = originalEnv[index]; });
});

test('v0 writes use only the independent API target and preserve revisions, idempotency and upstream errors', async () => {
  const body = '{"revision":7,"status":"suspended","reason":"核实"}';
  for (const [method, path, status] of [
    ['PATCH', '/business-targets/v0/product/accounts/account_1', 200],
    ['POST', '/business-targets/v0/product/reviews/review-2/decision', 200],
    ['PATCH', '/business-targets/v0/product/accounts/conflict', 409],
    ['PATCH', '/business-targets/v0/product/catalog/item_1', 200],
    ['PATCH', '/business-targets/v0/product/activities/activity_1', 200],
    ['POST', '/business-targets/v0/product/participations/part_1/decision', 200],
    ['POST', '/business-targets/v0/product/withdrawals/withdrawal_1/decision', 200],
    ['POST', '/business-targets/v0/product/earnings/earning_1/settle', 200],
    ['POST', '/business-targets/v0/product/publications/publication_1/takedown', 200],
  ] as const) {
    const result = await send(path, method, body);
    expect(result.status).toBe(status);
    expect(result.headers['set-cookie']).toBeUndefined();
    expect(JSON.parse(result.body)).toEqual({ upstream: 0, body });
    expect(hits[0].at(-1)).toEqual({ method, path: path.replace('/business-targets/v0/product/', '/admin/v1/product/'), cookie: undefined, body, idempotency: 'proxy-verification-key' });
  }
  expect(hits.slice(1).flat()).toEqual([]);
});

test('v0 denies every other write and ambiguous path before contacting any upstream', async () => {
  const before = hits.map(list => list.length);
  for (const [method, suffix] of [
    ['POST', 'auth/bootstrap'], ['GET', 'auth/login'], ['POST', 'auth/login'],
    ['PATCH', 'product/accounts'], ['POST', 'product/accounts/account_1'],
    ['DELETE', 'product/accounts/account_1'], ['PATCH', 'product/accounts/batch-suspend'],
    ['PATCH', 'product/accounts/export'], ['PATCH', 'product/accounts/create'],
    ['POST', 'product/reviews/review-2'], ['PATCH', 'product/reviews/review-2/decision'],
    ['POST', 'product/reviews/review-2/decision?revision=7'],
    ['PATCH', 'product/accounts/account_1?status=suspended'],
    ['PATCH', 'product/accounts/%61ccount_1'], ['PATCH', 'product/accounts/a%2fb'],
    ['PATCH', 'product/accounts/a%252fb'], ['PATCH', 'product/accounts/../accounts/account_1'],
    ['PATCH', 'product/accounts/account_1/'], ['PATCH', 'product//accounts/account_1'],
    ['PATCH', 'product/accounts/a\\b'], ['PATCH', 'product/accounts/account_1#fragment'],
    ['POST', 'product/admin-auth/login/password'], ['PATCH', 'product/admin-users/account_1'],
  ]) {
    const result = await send('/business-targets/v0/' + suffix, method, '{}');
    expect(result.status, method + ' ' + suffix).toBe(suffix.includes('#') ? 400 : 403);
  }
  expect(hits.map(list => list.length)).toEqual(before);
});

test('v0 bootstrap remains GET-only on its separate auth target; reads still strip cookies', async () => {
  expect((await send('/business-targets/v0/auth/bootstrap?source=local')).status).toBe(200);
  expect(hits[1].at(-1)).toMatchObject({ path: '/api/bootstrap?source=local', cookie: undefined });
  const result = await send('/business-targets/v0/product/accounts?page=2');
  expect(result.status).toBe(200);
  expect(result.headers['set-cookie']).toBeUndefined();
  expect(hits[0].at(-1)).toMatchObject({ path: '/admin/v1/product/accounts?page=2', cookie: undefined });
});

test('a failed v0 write is attempted once and never sent to another target', async () => {
  const before = hits.map(list => list.length);
  expect((await send('/business-targets/v0/product/accounts/disconnect', 'PATCH', '{"revision":1}')).status).toBe(502);
  expect(hits.map(list => list.length)).toEqual([before[0] + 1, ...before.slice(1)]);
});

test('v1 API and auth routing keep their original independent targets and cookie semantics', async () => {
  const api = await send('/admin/v1/product/accounts/a', 'PATCH', '{"revision":3}');
  expect(JSON.parse(api.body).upstream).toBe(2);
  expect(api.headers['set-cookie']).toBeDefined();
  expect(hits[2].at(-1)?.cookie).toBe('local_session=must-not-reach-v0');
  const auth = await send('/api/admin-auth/me');
  expect(JSON.parse(auth.body).upstream).toBe(3);
});

test('v0 target validation rejects non-loopback origins and URL credentials or extra components', () => {
  const previous = process.env.BUSINESS_ADMIN_V0_API_TARGET;
  try {
    for (const origin of ['https://127.0.0.1:18084', 'http://example.com:18084', 'http://user:pass@127.0.0.1:18084', 'http://127.0.0.1:18084/path', 'http://127.0.0.1:18084/?query=1', 'http://127.0.0.1:18084/#fragment']) {
      process.env.BUSINESS_ADMIN_V0_API_TARGET = origin;
      expect(() => (config as UserConfigFnObject)({ mode: 'test', command: 'serve' }), origin).toThrow('旧管理目标必须是已确认的本地 HTTP origin。');
    }
  } finally { process.env.BUSINESS_ADMIN_V0_API_TARGET = previous; }
});


test('creator workflow routes reach only the isolated runtime; other namespaces remain closed', async () => {
  const before = hits.map(list => list.length);
  for (const [method, suffix] of [
    ['GET', 'work-orders?source=creator'], ['GET', 'work-orders/order-1'],
    ['GET', 'work-orders/workbench'], ['GET', 'work-orders/workload?source=creator'],
    ['GET', 'work-orders/workload/old-admin?source=report'], ['GET', 'reviewers/directory'],
    ['GET', 'workflows'], ['GET', 'reviewers?q=old'], ['POST', 'creators/sync'],
    ['POST', 'work-orders/order-1/claim'], ['POST', 'work-orders/order-1/check'],
    ['POST', 'work-orders/order-1/decide'], ['POST', 'work-orders/order-1/reconcile'],
    ['POST', 'workflows'], ['POST', 'workflows/flow-1/publish'],
  ]) {
    const result = await send('/business-targets/v0/product/' + suffix, method, method === 'POST' ? '{"revision":2}' : undefined);
    expect(result.status).toBe(200); expect(JSON.parse(result.body).upstream).toBe(4);
    expect(result.headers['set-cookie']).toBeUndefined();
    expect(hits[4].at(-1)).toMatchObject({ cookie: undefined, path: '/admin/v1/product/' + suffix });
  }
  expect(hits.slice(0, 4).map(list => list.length)).toEqual(before.slice(0, 4));
  const count = hits[4].length;
  for (const suffix of ['work-orders/order-1/execute', 'workflows/flow-1/delete', 'creators/id/decision', 'reviewers/impersonate']) {
    expect((await send('/business-targets/v0/product/' + suffix, 'POST', '{}')).status).toBe(403);
  }
  expect(hits[4]).toHaveLength(count);
});
