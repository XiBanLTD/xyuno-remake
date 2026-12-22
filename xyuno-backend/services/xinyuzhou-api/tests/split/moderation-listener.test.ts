import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { caseListener } from '../../src/api/cases/archive-listener.js';
import { moderationListener } from '../../src/api/security-audit/moderation-listener.js';
import type { ModerationService } from '../../src/business/moderation/service.js';

const token = 'm'.repeat(32);
const identity = {
    operation_id: 'op-1', request_id: 'req-1', tenant_id: 't-1', account_id: 'a-1', model_id: 'm-1',
    model_version: 'v1', policy_ref: 'policy-1', direction: 'input',
};

function fakeService() {
    const calls: string[] = [];
    const service = {
        policy: (ref: string) => { calls.push('policy:' + ref); return ref === 'known' ? { mode: 'block' } : undefined; },
        check: async () => { calls.push('check'); return { allowed: true }; },
        recordBlock: async () => { calls.push('blocked'); },
        recordUnavailable: async () => { calls.push('unavailable'); },
    };
    return { calls, service: service as unknown as ModerationService };
}
async function listening(server: Server) {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}
async function closing(server: Server) {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}
const auth = { Authorization: 'Bearer ' + token };
const json = { ...auth, 'Content-Type': 'application/json' };

test('moderation listener serves the four guardrail routes', async () => {
    const { calls, service } = fakeService();
    let ready = 0;
    const observed: boolean[] = [];
    const server = moderationListener(token, service, async () => { ready++; }, (_ms, failed) => { observed.push(failed); });
    const base = await listening(server);
    try {
        const check = await fetch(base + '/internal/v1/inference-moderation', {
            method: 'POST', headers: json, body: JSON.stringify({ ...identity, text: 'hello' }),
        });
        assert.equal(check.status, 200);
        assert.deepEqual(await check.json(), { code: 'ok', data: { allowed: true } });

        const blocked = await fetch(base + '/internal/v1/inference-moderation/blocked', {
            method: 'POST', headers: json,
            body: JSON.stringify({ ...identity, failure_reason: 'moderation_blocked', occurred_at: new Date().toISOString() }),
        });
        assert.equal(blocked.status, 204);

        const unavailable = await fetch(base + '/internal/v1/inference-moderation/unavailable', {
            method: 'POST', headers: json,
            body: JSON.stringify({ ...identity, failure_reason: 'moderation_peer_unavailable', occurred_at: new Date().toISOString() }),
        });
        assert.equal(unavailable.status, 204);

        const policy = await fetch(base + '/internal/v1/guardrail-policies/known', { headers: auth });
        assert.equal(policy.status, 200);
        assert.deepEqual(await policy.json(), { code: 'ok', data: { ref: 'known', exists: true, mode: 'block' } });

        assert.deepEqual(calls, ['check', 'blocked', 'unavailable', 'policy:known']);
        assert.equal(ready, 4);
        assert.deepEqual(observed, [false, false, false]);
    } finally { await closing(server); }
});

test('moderation listener rejects a missing or wrong token like the case listener', async () => {
    const { calls, service } = fakeService();
    const moderation = moderationListener(token, service, async () => {});
    const archive = caseListener(token, async () => {});
    const [moderationBase, archiveBase] = [await listening(moderation), await listening(archive)];
    try {
        for (const headers of [{}, { Authorization: 'Bearer ' + 'x'.repeat(32) }, { Authorization: token }]) {
            const expected = await fetch(archiveBase + '/internal/v1/case-events', { method: 'POST', headers });
            assert.equal(expected.status, 401);
            const expectedBody = await expected.json();
            for (const [method, path] of [['POST', '/internal/v1/inference-moderation'],
                ['POST', '/internal/v1/inference-moderation/blocked'], ['POST', '/internal/v1/inference-moderation/unavailable'],
                ['GET', '/internal/v1/guardrail-policies/known'], ['POST', '/internal/v1/case-events']]) {
                const response = await fetch(moderationBase + path, { method, headers });
                assert.equal(response.status, 401, method + ' ' + path);
                assert.deepEqual(await response.json(), expectedBody);
            }
        }
        assert.deepEqual(calls, []);
    } finally { await Promise.all([closing(moderation), closing(archive)]); }
});

test('moderation listener answers 404 for case and other internal routes', async () => {
    const { calls, service } = fakeService();
    const server = moderationListener(token, service, async () => {});
    const base = await listening(server);
    try {
        for (const [method, path] of [['POST', '/internal/v1/case-events'], ['POST', '/internal/v1/communication-check'],
            ['GET', '/internal/v1/inference-moderation'], ['GET', '/internal/v1/taxonomy'], ['GET', '/']]) {
            const response = await fetch(base + path, { method, headers: json });
            assert.equal(response.status, 404, method + ' ' + path);
            assert.deepEqual(await response.json(), { code: 'not_found', data: null, message: '接口不存在。' });
        }
        assert.deepEqual(calls, []);
    } finally { await closing(server); }
});

test('moderation listener keeps the shared body mapping and token length rule', async () => {
    const { service } = fakeService();
    assert.throws(() => moderationListener('short', service, async () => {}), /at least 32 bytes/);
    const server = moderationListener(token, service, async () => {});
    const base = await listening(server);
    try {
        const invalid = await fetch(base + '/internal/v1/inference-moderation', { method: 'POST', headers: json, body: '{' });
        assert.equal(invalid.status, 400);
        assert.deepEqual(await invalid.json(), { code: 'invalid_request', data: null, message: '请求内容无效。' });
        const large = await fetch(base + '/internal/v1/inference-moderation', {
            method: 'POST', headers: json, body: JSON.stringify({ ...identity, text: 'x'.repeat(40000) }),
        });
        assert.equal(large.status, 413);
        const semantic = await fetch(base + '/internal/v1/inference-moderation', { method: 'POST', headers: json, body: '{}' });
        assert.equal(semantic.status, 400);
        assert.equal((await semantic.json()).code, 'invalid_moderation');
    } finally { await closing(server); }
});
