import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createManagementApp } from '../src/api/app.js';
import type { BootstrapService } from '../src/business/bootstrap.js';
import type { AdminAuthService } from '../src/business/admin-auth.js';
import type { ModelCatalogService } from '../src/business/model-catalog.js';
/**
 * D3（用户 2026-12-28 授权）：路径段里的非法百分号编码（如 %ZZ）是客户端错误，返回 400，且在调用业务服务之前。
 * 原先 decodeURIComponent 抛 URIError，落入通用 500「管理服务暂时不可用。」。
 */
test('admin-users 与 model-catalog 路径的非法百分号编码返回 400，不调用业务服务', async t => {
  const calls: unknown[][] = [];
  const bootstrap = { authenticate: async () => ({ id: 'root', name: 'root', role: 'superadmin' }) } as unknown as BootstrapService;
  const adminAuth = { detail: async (_auth: string, id: string) => { calls.push(['detail', id]); return { id }; } } as unknown as AdminAuthService;
  const modelCatalog = { handle: async (_actor: unknown, _method: string, route: string[]) => { calls.push(['catalog', route]); return { route }; } } as unknown as ModelCatalogService;
  const server = http.createServer(createManagementApp(bootstrap, { clean: value => value }, { adminAuth, modelCatalog }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const port = (server.address() as { port: number }).port;
  const get = (path: string) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers: { Authorization: 'Bearer root-token' }, agent: false }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    }).on('error', reject);
  });
  for (const path of ['/api/admin-users/%ZZ', '/api/admin-users/%E0%A4%A', '/api/model-catalog/%ZZ', '/api/model-catalog/models/%']) {
    const observed = await get(path);
    assert.equal(observed.status, 400, path);
    assert.equal(observed.body.error.message, '请求路径编码无效。', path);
  }
  assert.deepEqual(calls, [], '失败前不得调用业务服务');
  // 合法编码照常解码。
  assert.equal((await get('/api/admin-users/a%2Fb')).status, 200);
  assert.equal((await get('/api/model-catalog/%E6%A8%A1%E5%9E%8B')).status, 200);
  assert.deepEqual(calls, [['detail', 'a/b'], ['catalog', ['模型']]]);
});
