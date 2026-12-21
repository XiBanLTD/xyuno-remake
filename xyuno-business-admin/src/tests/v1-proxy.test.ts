// @vitest-environment node
import { createServer as createHttpServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createServer, type UserConfigFnObject, type ViteDevServer } from 'vite';
import config from '../../vite.config';
type Hit = { method: string; path: string; body: string; idempotency?: string; authorization?: string; upgrade?: boolean };
const envKeys = ['BUSINESS_ADMIN_API_TARGET', 'BUSINESS_ADMIN_AUTH_TARGET'] as const;
const [API, AUTH] = [0, 1];
const hits: Hit[][] = [[], []];
const upstreams: Server[] = [];
const originalEnv = envKeys.map(key => process.env[key]);
let vite: ViteDevServer, port: number, cacheDir: string;
type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
function send(path: string, method = 'GET', body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: {
      'content-type': 'application/json', authorization: 'Bearer admin-token', 'idempotency-key': 'v1-proxy-key',
      ...(body ? { 'content-length': Buffer.byteLength(body) } : {}),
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
      hits[index].push({ method: req.method!, path: req.url!, body, idempotency: req.headers['idempotency-key'] as string, authorization: req.headers.authorization });
      if (index === AUTH && req.url!.startsWith('/api/admin-auth/'))
        res.setHeader('set-cookie', 'xyuno_admin_session=s1; HttpOnly; SameSite=Strict; Path=/api/admin-auth');
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('x-current-revision', '7');
      res.end(JSON.stringify({ code: 'ok', data: { path: req.url, body }, message: '成功' }));
    });
    upstream.on('upgrade', (req, socket) => { hits[index].push({ method: req.method!, path: req.url!, body: '', upgrade: true }); socket.destroy(); });
    upstreams.push(upstream);
    await new Promise<void>((resolve, reject) => { upstream.once('error', reject); upstream.listen(0, '127.0.0.1', resolve); });
    process.env[envKeys[index]] = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  }
  const resolved = (config as UserConfigFnObject)({ mode: 'test', command: 'serve' });
  cacheDir = await mkdtemp(join(tmpdir(), 'xyuno-v1-proxy-test-'));
  vite = await createServer({ ...resolved, configFile: false, cacheDir, optimizeDeps: { noDiscovery: true, include: [] }, logLevel: 'silent',
    server: { ...resolved.server, host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false } });
  await vite.listen();
  port = (vite.httpServer!.address() as AddressInfo).port;
}, 30_000);
afterAll(async () => {
  await vite?.close();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  await Promise.all(upstreams.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  envKeys.forEach((key, index) => { if (originalEnv[index] === undefined) delete process.env[key]; else process.env[key] = originalEnv[index]; });
});
const last = (index: number) => hits[index].at(-1)!;

test('v1 business paths reach the unchanged /admin/v1 backend paths with identical responses', async () => {
  const body = '{"revision":3,"status":"suspended"}';
  for (const [method, suffix, payload] of [
    ['GET', 'product/overview?tenant_id=t1&q=a+b', undefined],
    ['PATCH', 'product/accounts/acct%2F1', body],
    ['GET', 'capabilities', undefined],
    ['GET', 'tasks?offset=0&limit=50', undefined],
    ['POST', 'actions', body],
  ] as const) {
    const fresh = await send('/api/v1/' + suffix, method, payload);
    const fresher = last(API);
    const previous = await send('/admin/v1/' + suffix, method, payload);
    expect(fresher).toEqual({ ...last(API) });
    expect(fresher).toMatchObject({ method, path: '/admin/v1/' + suffix, body: payload ?? '', idempotency: 'v1-proxy-key', authorization: 'Bearer admin-token' });
    expect(fresh.status).toBe(previous.status);
    expect(fresh.body).toBe(previous.body);
    expect(fresh.headers['x-current-revision']).toBe('7');
  }
  expect(hits[AUTH]).toEqual([]);
});

test('v1 control-plane paths reach /api/* and the admin session cookie follows the browser path', async () => {
  const businessHits = hits[API].length;
  const login = await send('/api/v1/admin-auth/login/password', 'POST', '{"username":"root"}');
  expect(last(AUTH)).toMatchObject({ method: 'POST', path: '/api/admin-auth/login/password', body: '{"username":"root"}' });
  expect(login.headers['set-cookie']).toEqual(['xyuno_admin_session=s1; HttpOnly; SameSite=Strict; Path=/api/v1/admin-auth']);
  const previous = await send('/api/admin-auth/me');
  expect(previous.headers['set-cookie']).toEqual(['xyuno_admin_session=s1; HttpOnly; SameSite=Strict; Path=/api/admin-auth']);
  for (const [suffix, backend] of [
    ['admin-users/ops?limit=30', '/api/admin-users/ops?limit=30'],
    ['service-connections/clients?page=1&page_size=100', '/api/service-connections/clients?page=1&page_size=100'],
    ['admin-auth/me', '/api/admin-auth/me'],
  ]) {
    await send('/api/v1/' + suffix);
    expect(last(AUTH).path).toBe(backend);
  }
  expect(hits[API].length).toBe(businessHits);
});

test('v1 keeps the control-plane allowlist and does not forward unknown paths', async () => {
  const before = hits.map(list => list.length);
  for (const path of ['/api/v1/admin-auth/sessions', '/api/v1/service-connections/authorization/sideways', '/api/v1/internal/v1/case-events', '/api/v1/providers'])
    await send(path);
  expect(hits.map(list => list.length)).toEqual(before);
});

test('the ticket events WebSocket upgrade is forwarded to the backend path', async () => {
  await new Promise<void>(resolve => {
    const req = request({ hostname: '127.0.0.1', port, path: '/api/v1/product/tickets/events/ws', headers: {
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    } });
    req.on('upgrade', (_res, socket) => { socket.destroy(); resolve(); });
    req.on('response', () => resolve());
    req.on('error', () => resolve());
    req.end();
  });
  await expect.poll(() => hits[API].some(hit => hit.upgrade && hit.path === '/admin/v1/product/tickets/events/ws')).toBe(true);
});
