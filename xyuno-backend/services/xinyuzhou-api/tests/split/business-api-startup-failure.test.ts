import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { createBusinessApi, type BusinessApiOptions } from '../../src/runtime/application.js';
/**
 * Q6：createBusinessApi 在装配中途同步抛错时，调用方拿不到 close()。已建立的连接池与 product 定时器必须被释放，原错误原样抛出。
 * 本文件用不可连接的本机端口：装配阶段不会真正连库，启动阶段的连接尝试会很快失败。
 */
const unreachable = 'postgres://xyuno@127.0.0.1:1/none';
const longToken = 'a'.repeat(40);
function observe() {
    const pools: pg.Pool[] = [];
    const OriginalPool = pg.Pool;
    const connecting = { started: false };
    const realConnect = pg.Client.prototype.connect;
    // 启动任务（withMigrationLock）一开始就会用独立的 pg.Client 连库。
    pg.Client.prototype.connect = function (this: pg.Client, ...args: unknown[]) {
        connecting.started = true;
        return (realConnect as (...inner: unknown[]) => unknown).apply(this, args);
    } as typeof realConnect;
    class TrackedPool extends OriginalPool {
        constructor(...args: ConstructorParameters<typeof OriginalPool>) {
            super(...args);
            pools.push(this);
        }
    }
    (pg as { Pool: unknown }).Pool = TrackedPool;
    const created = new Set<unknown>(), live = new Set<unknown>();
    const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
        const handle = realSet(...args);
        created.add(handle);
        live.add(handle);
        return handle;
    }) as typeof setInterval;
    globalThis.clearInterval = ((handle?: Parameters<typeof clearInterval>[0]) => {
        live.delete(handle);
        realClear(handle);
    }) as typeof clearInterval;
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', record);
    return {
        pools, created, live, connecting, unhandled,
        restore() {
            (pg as { Pool: unknown }).Pool = OriginalPool;
            pg.Client.prototype.connect = realConnect;
            globalThis.setInterval = realSet;
            globalThis.clearInterval = realClear;
            process.off('unhandledRejection', record);
        },
        async poolsEnded() {
            for (let attempt = 0; attempt < 300 && !pools.every(pool => pool.ended); attempt++) await delay(10);
            return pools.every(pool => pool.ended);
        },
    };
}
function setup(t: test.TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'business-api-startup-'));
    const watch = observe();
    t.after(() => { watch.restore(); rmSync(dir, { recursive: true, force: true }); });
    const options = (extra: Partial<BusinessApiOptions>): BusinessApiOptions => ({
        role: 'legacy', postgres: unreachable, schema: 'startup_failure', upstream: 'http://127.0.0.1:1',
        credentialFile: join(dir, 'service.token'), assetStorage: null, ...extra,
    });
    return { watch, options };
}
function failure(run: () => unknown): unknown {
    try { run(); } catch (error) { return error; }
    assert.fail('createBusinessApi should have thrown');
}
test('词库读取器在建池后同步抛错：主池关闭，错误原样抛出', async t => {
    const { watch, options } = setup(t);
    const error = failure(() => createBusinessApi(options({ caseArchivePeer: { origin: 'http://case.example.test', token: longToken } })));
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Taxonomy communication requires credentials and HTTPS or loopback');
    assert.equal(watch.pools.length, 1);
    assert.equal(await watch.poolsEnded(), true);
    assert.equal(watch.live.size, 0);
    assert.deepEqual(watch.unhandled, []);
});
test('legacy 角色在 product 定时器启动后抛错：两个池关闭，定时器全部清除', async t => {
    const { watch, options } = setup(t);
    // 非 loginOnly 的邮件配置要读 AccessKey 文件，此处文件不存在，在 product 构造之后同步抛错。
    const error = failure(() => createBusinessApi(options({
        emailAuth: { appId: 'app', legalVersion: '', loginOnly: false, publicOrigin: 'http://127.0.0.1', sender: 'a@example.test', accessKeyFile: join(tmpdir(), 'missing-access-key') } as BusinessApiOptions['emailAuth'],
    })));
    assert.ok(error instanceof Error);
    assert.equal(watch.created.size, 1, 'product 的 dashboard 定时器已启动');
    assert.equal(watch.pools.length, 2);
    assert.equal(await watch.poolsEnded(), true);
    assert.equal(watch.live.size, 0);
    assert.deepEqual(watch.unhandled, []);
});
test('启动任务已开始后抛错：整条关闭路径执行，后台启动失败不产生未处理拒绝', async t => {
    const { watch, options } = setup(t);
    const lateError = new Error('late construction failure');
    // 启动任务一开始就会连库；此后读取 appId（createApiRouter 装配时）才抛错。
    const emailAuth = {
        get appId(): string { if (watch.connecting.started) throw lateError; return 'app'; },
        legalVersion: '', loginOnly: true, publicOrigin: 'http://127.0.0.1',
    } as unknown as BusinessApiOptions['emailAuth'];
    const error = failure(() => createBusinessApi(options({ emailAuth })));
    assert.equal(error, lateError);
    assert.equal(await watch.poolsEnded(), true);
    assert.equal(watch.pools.length, 2);
    assert.equal(watch.live.size, 0);
    await delay(100);
    assert.deepEqual(watch.unhandled, []);
});
