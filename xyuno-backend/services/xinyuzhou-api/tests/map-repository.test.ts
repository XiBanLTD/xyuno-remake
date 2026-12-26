import test from 'node:test';
import assert from 'node:assert/strict';
import { BusinessError as HttpError } from '../src/shared/errors.js';
import { BusinessError as RuleFailure } from '../src/business/rules.js';
import { RuleError, BusinessError as RuleErrorAlias } from '../src/shared/rule-error.js';
import { mapRepository } from '../src/runtime/map-repository.js';
import { modelsRepository, providerLeasesRepository, providerExecutionsRepository } from '../src/runtime/inference-repositories.js';
import { PgModelsRepository } from '../src/data/repositories/inference-models.js';
import { PgProviderLeasesRepository } from '../src/data/repositories/inference-provider-leases.js';
import { PgProviderExecutionsRepository } from '../src/data/repositories/inference-http-provider.js';
import { jobAsync } from '../src/api/jobs/errors.js';
import { transportStatus } from '../src/infrastructure/inference/errors.js';

const convert = <T>(run: () => Promise<T>) => run().then(value => ({ converted: value }) as T, error => { throw new Error(`converted:${(error as Error).message}`); });

test('mapRepository 只暴露显式端口键，不暴露源对象的其他方法', () => {
    class Source { first() { return Promise.resolve(1); } second() { return Promise.resolve(2); } extra() { return Promise.resolve(3); } }
    const mapped = mapRepository<{ first(): Promise<number>; second(): Promise<number> }>(new Source(), { first: true, second: true }, jobAsync);
    assert.deepEqual(Object.keys(mapped).sort(), ['first', 'second']);
    assert.equal('extra' in mapped, false);
    assert.equal(typeof mapped.first, 'function');
});

test('mapRepository 以源对象为 this、原样透传参数并只调用一次', async () => {
    const calls: unknown[][] = [];
    class Source {
        private readonly marker = 'self';
        pick(a: string, b: number, c: { n: number }) { calls.push([this.marker, a, b, c]); return Promise.resolve({ a, b, c }); }
    }
    const mapped = mapRepository<Pick<Source, 'pick'>>(new Source(), { pick: true }, jobAsync);
    const object = { n: 1 };
    const result = await mapped.pick('x', 2, object);
    assert.deepEqual(calls, [['self', 'x', 2, object]]);
    assert.equal(calls[0][3], object);
    assert.equal(result.c, object);
});

test('mapRepository 每次调用都经过转换函数，成功值由转换函数决定', async () => {
    let conversions = 0;
    const counting = <T>(run: () => Promise<T>) => { conversions += 1; return run(); };
    const mapped = mapRepository<{ read(): Promise<string> }>({ read: async () => 'value' }, { read: true }, counting);
    assert.equal(await mapped.read(), 'value');
    assert.equal(await mapped.read(), 'value');
    assert.equal(conversions, 2);
    const wrapped = mapRepository<{ read(): Promise<{ converted: string } | string> }>({ read: async () => 'value' }, { read: true }, convert);
    assert.deepEqual(await wrapped.read(), { converted: 'value' });
});

test('mapRepository 同步抛出与异步拒绝都交给转换函数', async () => {
    const synchronous = mapRepository<{ run(): Promise<never> }>({ run: () => { throw new HttpError(404, 'gone', 'gone'); } }, { run: true }, jobAsync);
    const asynchronous = mapRepository<{ run(): Promise<never> }>({ run: async () => { throw new HttpError(409, 'stale', 'stale', { revision: 2 }); } }, { run: true }, jobAsync);
    const first = await synchronous.run().catch(error => error);
    const second = await asynchronous.run().catch(error => error);
    assert.ok(first instanceof RuleFailure);
    assert.equal(first.kind, 'missing');
    assert.ok(second instanceof RuleFailure);
    assert.equal(second.kind, 'conflict');
    assert.deepEqual(second.details, { revision: 2 });
});

test('mapRepository 在调用时才取源方法', async () => {
    const source = { read: async () => 'before' };
    const mapped = mapRepository<typeof source>(source, { read: true }, jobAsync);
    source.read = async () => 'after';
    assert.equal(await mapped.read(), 'after');
});

type Factory = (connection: never) => Record<string, (...args: unknown[]) => Promise<unknown>>;
const repositories: Array<{ name: string; make: Factory; source: { prototype: object }; keys: string[]; unexposed: string[] }> = [
    { name: 'modelsRepository', make: modelsRepository as unknown as Factory, source: PgModelsRepository, unexposed: ['bindingProviders'],
        keys: ['configurations', 'lockConfiguration', 'saveProvider', 'lockModel', 'providerExists', 'modelExists', 'saveModel', 'available', 'resolve'] },
    { name: 'providerLeasesRepository', make: providerLeasesRepository as unknown as Factory, source: PgProviderLeasesRepository, unexposed: [],
        keys: ['lockProvider', 'lockExecution', 'expire', 'hasLease', 'used', 'insert', 'renew', 'submit', 'release', 'releaseCompleted'] },
    { name: 'providerExecutionsRepository', make: providerExecutionsRepository as unknown as Factory, source: PgProviderExecutionsRepository, unexposed: [],
        keys: ['observeGatewayUsage', 'prepare', 'execution', 'complete', 'saveResponse', 'fail', 'exists'] },
];

for (const { name, make, source, keys, unexposed } of repositories) {
    test(`${name} 暴露的方法与端口完全一致`, () => {
        const repository = make({} as never);
        assert.deepEqual(Object.keys(repository).sort(), [...keys].sort());
        for (const key of unexposed) assert.equal(key in repository, false, `${key} 不属于端口`);
    });

    test(`${name} 每个方法转发参数，并把 HTTP 状态错误转为带状态码的业务错误`, async () => {
        const prototype = source.prototype as Record<string, unknown>;
        const originals = new Map(keys.map(key => [key, prototype[key]]));
        try {
            for (const key of keys) {
                const seen: unknown[][] = [];
                prototype[key] = function (this: unknown, ...args: unknown[]) { seen.push([this instanceof source as unknown, ...args]); return Promise.resolve(`${key}-ok`); };
                const repository = make({} as never);
                assert.equal(await repository[key]('a', 2, { n: 3 }), `${key}-ok`, key);
                assert.deepEqual(seen, [[true, 'a', 2, { n: 3 }]], key);
                prototype[key] = () => Promise.reject(new HttpError(402, `${key}_code`, `${key} message`, { key }));
                const thrown = await repository[key]().catch(error => error);
                assert.ok(thrown instanceof RuleFailure, `${key} 应转为业务错误`);
                assert.equal(thrown.kind, 'payment_required', key);
                assert.equal(thrown.code, `${key}_code`);
                assert.equal(transportStatus(thrown), 402, key);
                const plain = new Error(`${key} plain`);
                prototype[key] = () => Promise.reject(plain);
                assert.equal(await repository[key]().catch(error => error), plain, key);
            }
        } finally {
            for (const [key, value] of originals) prototype[key] = value;
        }
    });
}

test('RuleError 与旧名 BusinessError 是同一个类，业务层再导出也一致', () => {
    assert.equal(RuleErrorAlias, RuleError);
    assert.equal(RuleFailure, RuleError);
    const error = new RuleErrorAlias('conflict', 'revision_conflict', 'stale', { revision: 3 });
    assert.ok(error instanceof RuleError);
    assert.ok(error instanceof Error);
    assert.equal(error.kind, 'conflict');
    assert.equal(error.code, 'revision_conflict');
    assert.equal(error.message, 'stale');
    assert.deepEqual(error.details, { revision: 3 });
    assert.deepEqual(new RuleError('invalid', 'x', 'y').details, {});
});
