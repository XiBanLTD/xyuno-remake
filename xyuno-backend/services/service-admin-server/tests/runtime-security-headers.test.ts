import test from 'node:test';
import assert from 'node:assert/strict';
import { createManagementServer } from '../src/runtime/server.js';

// D3 用户 2026-12-28 授权修复（Q8）：runtime/server.ts 自己写出的响应（健康检查、未归属的业务路径）补 X-Content-Type-Options: nosniff。
// 本服务只提供 JSON 与下载，不提供页面，前端页面的 CSP 由托管静态文件的一侧设置，这里不加 CSP（见 docs/BACKEND_ARCHITECTURE_TODO.md Q8）。
test('responses written by the runtime server are marked nosniff', async (t) => {
    const app = createManagementServer({ postgres: { host: '/nonexistent-test-only' }, rootToken: 'fixture-root', secrets: [],
        bootstrap: { settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 0 } });
    t.after(() => app.close());
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const address = app.server.address();
    assert(address && typeof address === 'object');
    const get = (path: string) => fetch(`http://127.0.0.1:${address.port}${path}`);
    for (const [path, status] of [['/healthz', 200], ['/readyz', 503], ['/v1/models', 404], ['/api/v1/me', 404], ['/admin/v1/anything', 404]] as const) {
        const response = await get(path);
        assert.equal(response.status, status, path);
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
        assert.equal(response.headers.get('cache-control'), 'no-store', path);
        await response.arrayBuffer();
    }
    // The management routes keep setting the header themselves.
    const management = await get('/api/access');
    assert.equal(management.headers.get('x-content-type-options'), 'nosniff');
    await management.arrayBuffer();
});
