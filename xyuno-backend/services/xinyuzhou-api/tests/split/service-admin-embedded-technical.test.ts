import test from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
// service-admin-server 带有自己的 pg 副本；两个模块实例都要跟踪。
// @ts-expect-error 仅为取得第二个 pg 实例，没有类型声明路径
import adminPg from '../../../service-admin-server/node_modules/pg/lib/index.js';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import { createManagementServer, type ManagementServerOptions } from '../../../service-admin-server/src/runtime/server.js';
/**
 * Q7：service-admin-server 内嵌 Node technical 运行时（createManagementServer 的 `technical` 选项）的链路。
 * entries.test.ts 已覆盖入口归属与鉴权的读取例；这里补装配、经内嵌链路的读写、就绪探针联动和关闭清理。
 */
const rootToken = 'fixture-python-root';
const bootstrap = { settings: {}, voices: [], clientUrl: 'https://client.invalid', promptVariable: 'test', configuredSnCount: 0 };
async function listen(server: Server) {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address === 'object');
    return `http://127.0.0.1:${address.port}`;
}
test('内嵌 technical 运行时：装配、供应商读写、就绪探针联动与关闭清理', { timeout: 60000 }, async t => {
    const f = await endpointFixture(t, 'service-admin-technical');
    const management = createManagementServer({
        postgres: f.config.postgres, rootToken, secrets: [], bootstrap,
        technical: { config: f.config, schema: f.db.schema, assetStorage: f.storage },
    });
    let closed = false;
    t.after(async () => { if (!closed) await management.close(); });
    assert.ok(management.technical, '配置了 technical 才装配内嵌运行时');
    await Promise.all([management.ready, management.technical.business.ready]);
    const origin = await listen(management.server);
    const call = async (method: string, path: string, token: string, body?: unknown) => {
        const response = await fetch(origin + path, {
            method,
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, headers: response.headers, body: await response.json() as any };
    };
    const ready = await fetch(origin + '/readyz');
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: 'ok', service: 'service-admin-server' });
    // 写：root 经内嵌链路创建供应商，响应与列表都不含凭据；管理端响应头仍带 nosniff。
    const created = await call('POST', '/admin/v1/providers', f.token('root'), { name: '内嵌链路供应商', base_url: f.upstream + '/v1', api_key: 'fixture-provider-key', concurrency_limit: 2 });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.has_credential, true);
    assert.equal(JSON.stringify(created.body).includes('fixture-provider-key'), false);
    assert.equal(created.headers.get('x-content-type-options'), 'nosniff');
    // 读：同一链路读回刚写入的行，且落在 technical 使用的 schema。
    const listed = await call('GET', '/admin/v1/providers', f.token('root'));
    assert.equal(listed.status, 200);
    assert.ok(listed.body.items.some((item: { id: string; name: string }) => item.id === created.body.id && item.name === '内嵌链路供应商'));
    assert.equal(JSON.stringify(listed.body).includes('fixture-provider-key'), false);
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM "' + f.db.schema + '".model_providers WHERE id = $1', [created.body.id])).rows[0].n, 1);
    // 鉴权仍走 Node 管理授权：经销商 403，Python root 令牌 401，没有令牌 401。
    assert.equal((await call('POST', '/admin/v1/providers', f.token('dealer'), { name: 'x', base_url: f.upstream + '/v1', api_key: 'k' })).status, 403);
    assert.equal((await call('POST', '/admin/v1/providers', rootToken, { name: 'x', base_url: f.upstream + '/v1', api_key: 'k' })).status, 401);
    assert.equal((await fetch(origin + '/admin/v1/providers')).status, 401);
    // 就绪探针联动：内嵌运行时停止后 /readyz 降级为 503，/healthz 仍为 200。
    await management.technical.business.close();
    const degraded = await fetch(origin + '/readyz');
    assert.equal(degraded.status, 503);
    assert.equal((await degraded.json() as { status: string }).status, 'degraded');
    assert.equal((await fetch(origin + '/healthz')).status, 200);
    // 关闭：监听停止，内嵌运行时的连接池结束；再次关闭内嵌运行时是幂等的。
    const technicalPool = management.technical.business.db.pool;
    closed = true;
    await management.close();
    assert.equal(management.server.listening, false);
    assert.equal(technicalPool.ended, true);
    await management.technical.closeRuntime();
});
test('内嵌 technical 装配失败：管理端自己的连接池同样释放，原错误原样抛出', { timeout: 60000 }, async t => {
    const f = await endpointFixture(t, 'service-admin-technical-failure');
    const pools: pg.Pool[] = [];
    const OriginalPool = pg.Pool;
    class TrackedPool extends OriginalPool {
        constructor(...args: ConstructorParameters<typeof OriginalPool>) { super(...args); pools.push(this); }
    }
    const AdminPool = (adminPg as typeof pg).Pool;
    class AdminTrackedPool extends AdminPool {
        constructor(...args: ConstructorParameters<typeof AdminPool>) { super(...args); pools.push(this); }
    }
    (pg as { Pool: unknown }).Pool = TrackedPool;
    (adminPg as { Pool: unknown }).Pool = AdminTrackedPool;
    t.after(() => { (pg as { Pool: unknown }).Pool = OriginalPool; (adminPg as { Pool: unknown }).Pool = AdminPool; });
    let error: unknown;
    try {
        createManagementServer({
            postgres: f.config.postgres, rootToken, secrets: [], bootstrap,
            // 非 HTTPS 且非回环的词库对端：createBusinessApi 在建池后同步抛错。
            technical: { config: f.config, schema: f.db.schema, assetStorage: f.storage, caseArchivePeer: { origin: 'http://case.example.test', token: 'a'.repeat(40) } } as ManagementServerOptions['technical'],
        });
    } catch (caught) { error = caught; }
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Taxonomy communication requires credentials and HTTPS or loopback');
    // 管理端自己的池（1 个）加内嵌运行时的主池（1 个）都已结束。
    for (let attempt = 0; attempt < 300 && !(pools.length >= 2 && pools.every(pool => pool.ended)); attempt++) await delay(10);
    assert.ok(pools.length >= 2, '管理端与内嵌运行时各自建池');
    assert.deepEqual(pools.map(pool => pool.ended), pools.map(() => true));
});
