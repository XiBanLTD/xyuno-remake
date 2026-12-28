import test from 'node:test';
import assert from 'node:assert/strict';
import { BusinessError as HttpError } from '../src/shared/errors.js';
import { BusinessError as RuleFailure, type FailureKind } from '../src/business/rules.js';
import { jobAsync, jobFailure, jobResult, jobStatus } from '../src/api/jobs/errors.js';
import { socialRule } from '../src/api/product/social-errors.js';
import { commerceRule } from '../src/api/product/commerce-errors.js';
import { domainAsync, transportStatus } from '../src/infrastructure/inference/errors.js';

// 仓储包装使用的四个转换函数：HTTP 版错误按状态码转为业务错误，其余原样抛出。
// 状态表独立于实现书写，替换手写包装前后都必须通过。
const common: Record<number, FailureKind> = { 400: 'invalid', 401: 'unauthorized', 403: 'forbidden', 404: 'missing', 405: 'method_not_allowed', 409: 'conflict', 422: 'unprocessable', 429: 'rate_limited', 502: 'upstream', 503: 'unavailable' };
const probes = [200, 400, 401, 402, 403, 404, 405, 409, 413, 418, 422, 429, 500, 502, 503, 504];
const withPayment = { ...common, 402: 'payment_required' as FailureKind };
const withTransport = { ...withPayment, 504: 'gateway_timeout' as FailureKind };
// D3 用户 2026-12-28 授权修复（Q2）：任务路径补全 402、413、504，其余错误状态（418、500 等）按 upstream 转为业务错误并记住原状态码，
// 任务失败记录因此保留上游真实 code/message，而不是 generation_failed。
const jobKinds = { ...withTransport, 413: 'payload_too_large' as FailureKind };

type Conversion = (run: () => Promise<unknown>) => Promise<unknown>;
const conversions: Array<{ name: string; convert: Conversion; kinds: Record<number, FailureKind>; usesExtra: boolean }> = [
    { name: 'jobAsync', convert: jobAsync, kinds: jobKinds, usesExtra: false },
    { name: 'socialRule', convert: socialRule, kinds: common, usesExtra: true },
    { name: 'commerceRule', convert: commerceRule, kinds: withPayment, usesExtra: true },
    { name: 'domainAsync', convert: domainAsync, kinds: withTransport, usesExtra: true },
];

function httpError(status: number, extra?: Record<string, unknown>, details?: Record<string, unknown>) {
    const error = new HttpError(status, `code_${status}`, `message ${status}`, details);
    if (extra) error.extra = extra;
    return error;
}
async function failure(run: () => Promise<unknown>): Promise<unknown> {
    try { await run(); } catch (error) { return error; }
    throw new assert.AssertionError({ message: '应当抛出错误' });
}

for (const { name, convert, kinds, usesExtra } of conversions) {
    test(`${name} 状态表：已映射状态转为业务错误，其余原样抛出`, async () => {
        for (const status of probes) {
            const original = httpError(status, undefined, { status });
            const thrown = await failure(() => convert(async () => { throw original; }));
            if (kinds[status]) {
                assert.ok(thrown instanceof RuleFailure, `${name} ${status} 应转为业务错误`);
                assert.equal(thrown.kind, kinds[status], `${name} ${status} kind`);
                assert.equal(thrown.code, `code_${status}`);
                assert.equal(thrown.message, `message ${status}`);
                assert.deepEqual(thrown.details, { status });
                assert.equal(thrown instanceof HttpError, false);
            } else if (name === 'domainAsync' || (name === 'jobAsync' && status >= 400)) {
                assert.ok(thrown instanceof RuleFailure, `${name} ${status} 应转为业务错误`);
                assert.equal(thrown.kind, 'upstream', `${name} ${status} 未映射状态按 upstream`);
                assert.equal(thrown.code, `code_${status}`);
                assert.deepEqual(thrown.details, { status });
            } else {
                assert.equal(thrown, original, `${name} ${status} 应原样抛出同一对象`);
            }
            if (name === 'domainAsync') assert.equal(transportStatus(thrown as Error), status, `${name} ${status} 保留原始状态码`);
            if (name === 'jobAsync' && status >= 400) assert.equal(jobStatus(thrown as Error) ?? status, status, `${name} ${status} 未映射状态保留原始状态码`);
        }
    });

    test(`${name} 非 HTTP 错误、业务错误、非 Error 值原样抛出，成功值原样返回`, async () => {
        const plain = new Error('boom');
        const rule = new RuleFailure('conflict', 'revision_conflict', 'stale', { revision: 3 });
        const typed = new TypeError('type');
        for (const original of [plain, rule, typed, 'text', 7, null, undefined]) {
            const thrown = await failure(() => convert(async () => { throw original; }));
            assert.equal(thrown, original);
        }
        const value = { rows: [1, 2] };
        assert.equal(await convert(async () => value), value);
        assert.equal(await convert(async () => undefined), undefined);
    });

    test(`${name} 同步抛出的错误同样被转换`, async () => {
        const thrown = await failure(() => convert((() => { throw httpError(404); }) as () => Promise<unknown>));
        assert.ok(thrown instanceof RuleFailure);
        assert.equal(thrown.kind, 'missing');
        const original = new Error('sync');
        assert.equal(await failure(() => convert((() => { throw original; }) as () => Promise<unknown>)), original);
    });

    test(`${name} 详情来源：${usesExtra ? 'extra 优先于 details' : '只用 details'}`, async () => {
        const extra = { from: 'extra' };
        const details = { from: 'details' };
        const both = await failure(() => convert(async () => { throw httpError(409, extra, details); })) as RuleFailure;
        assert.deepEqual(both.details, usesExtra ? extra : details);
        const onlyDetails = await failure(() => convert(async () => { throw httpError(409, undefined, details); })) as RuleFailure;
        assert.deepEqual(onlyDetails.details, details);
        const neither = await failure(() => convert(async () => { throw httpError(409); })) as RuleFailure;
        assert.deepEqual(neither.details, {});
        // 空对象 extra 也是真值
        const emptyExtra = await failure(() => convert(async () => { throw httpError(409, {}, details); })) as RuleFailure;
        assert.deepEqual(emptyExtra.details, usesExtra ? {} : details);
    });
}

test('jobFailure 与 jobResult 与 jobAsync 使用同一张状态表', () => {
    for (const status of probes) {
        const original = httpError(status, { from: 'extra' }, { status });
        const converted = jobFailure(original);
        if (jobKinds[status] || status >= 400) {
            assert.ok(converted instanceof RuleFailure);
            assert.equal((converted as RuleFailure).kind, jobKinds[status] ?? 'upstream');
            assert.deepEqual((converted as RuleFailure).details, { status });
        } else {
            assert.equal(converted, original);
        }
        let thrown: unknown;
        try { jobResult(() => { throw original; })(); } catch (error) { thrown = error; }
        assert.equal(thrown instanceof RuleFailure, Boolean(jobKinds[status]) || status >= 400);
    }
    assert.equal(jobResult((a: number, b: number) => a + b)(2, 3), 5);
});

test('四个转换函数的差异：402 与 504 的归属', async () => {
    const fingerprints = await Promise.all(conversions.map(async ({ name, convert }) => {
        const entries: string[] = [];
        for (const status of [402, 413, 504]) {
            const thrown = await failure(() => convert(async () => { throw httpError(status); }));
            entries.push(`${status}:${thrown instanceof RuleFailure ? thrown.kind : 'passthrough'}`);
        }
        return `${name} ${entries.join(' ')}`;
    }));
    assert.deepEqual(fingerprints, [
        'jobAsync 402:payment_required 413:payload_too_large 504:gateway_timeout',
        'socialRule 402:passthrough 413:passthrough 504:passthrough',
        'commerceRule 402:payment_required 413:passthrough 504:passthrough',
        'domainAsync 402:payment_required 413:upstream 504:gateway_timeout',
    ]);
});
