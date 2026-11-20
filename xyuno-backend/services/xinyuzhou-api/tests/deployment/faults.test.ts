import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deploymentRuntime, delay } from './helpers/runtime.ts';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import WebSocket from 'ws';
import { once } from 'node:events';

test('independent clients: 32 concurrent idempotent writes, revision races and tenant isolation', async () => {
    const cleanup: (() => Promise<void>)[] = [];
    try {
        const f = await deploymentRuntime({ after: fn => cleanup.push(fn) });
        const key = randomUUID(), body = { kind: 'character', name: 'deployment-concurrency', content: { identity: 'fixture', opening: 'hello' } };
        const replies = await Promise.all(Array.from({ length: 32 }, (_, i) => f.request(f.clients[i % 2]!.base, 'POST', '/api/v1/works', body, { key })));
        assert(replies.every(r => r.status === 200), JSON.stringify(replies));
        const ids = new Set(replies.map(r => r.body.id)); assert.equal(ids.size, 1);
        const work = replies[0]!.body;
        assert.equal((await f.db.query('SELECT count(*)::int AS n FROM personal_works WHERE id=$1', [work.id])).rows[0].n, 1);
        const conflict = await f.request(f.clients[1]!.base, 'POST', '/api/v1/works', { ...body, name: 'different' }, { key });
        assert.equal(conflict.status, 409); assert.equal(conflict.body.error.code, 'idempotency_conflict');
        const changes = await Promise.all(Array.from({ length: 16 }, (_, i) => f.request(f.clients[i % 2]!.base, 'PATCH', '/api/v1/works/' + work.id, { revision: work.revision, name: 'winner-' + i })));
        assert.equal(changes.filter(r => r.status === 200).length, 1, JSON.stringify(changes));
        assert(changes.filter(r => r.status !== 200).every(r => r.status === 409 && r.body.error.code === 'revision_conflict'));
        assert.equal(Number((await f.db.query('SELECT revision FROM personal_works WHERE id=$1', [work.id])).rows[0].revision), work.revision + 1);
        const tenant = await f.request(f.clients[1]!.base, 'POST', '/api/v1/works', body, { key, actor: 'carol' });
        assert.equal(tenant.status, 200); assert.notEqual(tenant.body.id, work.id);
        assert.equal((await f.request(f.clients[0]!.base, 'GET', '/api/v1/works/' + work.id, undefined, { actor: 'carol' })).status, 404);
        assert.equal((await f.db.query('SELECT count(*)::int AS n FROM idempotency WHERE key=$1', [key])).rows[0].n, 2);
    } finally { for (const close of cleanup.reverse()) await close(); }
}, 60000);

test('real worker: singleton, cross-client cancel once, lock loss stops claims, SIGKILL preserves 45s lease and request identity', async () => {
    const cleanup: (() => Promise<void>)[] = [];
    try {
        const f = await deploymentRuntime({ after: fn => cleanup.push(fn) }, { holdInference: true });
        const a = f.clients[0]!.base, b = f.clients[1]!.base;
        const job = async (text: string, actor = 'alice') => {
            const reply = await f.request(a, 'POST', '/api/v1/assist/polish', { text }, { actor });
            assert.equal(reply.status, 202, JSON.stringify(reply)); return reply.body;
        };
        const step = async (id: string) => {
            let value: any;
            await f.until(async () => { value = (await f.db.query('SELECT * FROM generation_steps WHERE job_id=$1', [id])).rows[0]; return value && f.calls.some(c => c.path === '/internal/v1/inference' && c.requestId === value.request_id); });
            return value;
        };
        const first = await f.startWorker(), duplicate = await f.startWorker(false);
        await f.until(() => duplicate.child.exitCode !== null); assert.notEqual(duplicate.child.exitCode, 0);
        const cancelJob = await job('CANCEL_ONCE'), cancelStep = await step(cancelJob.id);
        const cancelled = await f.request(b, 'POST', `/api/v1/tasks/${cancelJob.id}/cancel`, {});
        assert.equal(cancelled.status, 200); assert.equal(cancelled.body.status, 'cancelled');
        await delay(500);
        assert.equal(f.calls.filter(c => c.path === `/gateway/v1/requests/${cancelStep.request_id}/cancel`).length, 1);
        assert.equal((await f.db.query('SELECT credential FROM generation_jobs WHERE id=$1', [cancelJob.id])).rows[0].credential, null);

        const inflight = await job('INFLIGHT_DURING_LOCK_LOSS', 'bob'), inflightStep = await step(inflight.id);

        // Stop the event loop while severing its lock, ensuring a pending job exists
        // before loss handling resumes. SIGCONT must enter shutdown, never claim it.
        first.child.kill('SIGSTOP');
        const lock = await f.db.query("SELECT a.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE l.locktype='advisory' AND l.granted AND a.application_name=$1", [first.appName]);
        assert.equal(lock.rowCount, 1);
        await f.db.query('SELECT pg_terminate_backend($1)', [lock.rows[0].pid]);
        const pending = await job('WAIT_FOR_REPLACEMENT');
        first.child.kill('SIGCONT');
        await f.until(() => first.child.exitCode !== null || first.child.signalCode !== null);
        assert.equal((await f.db.query('SELECT status FROM generation_jobs WHERE id=$1', [pending.id])).rows[0].status, 'pending');
        assert.equal((await f.db.query('SELECT count(*)::int AS n FROM generation_steps WHERE job_id=$1', [pending.id])).rows[0].n, 0);
        const unknown = (await f.db.query('SELECT status,credential FROM generation_jobs WHERE id=$1', [inflight.id])).rows[0];
        assert.equal(unknown.status, 'running'); assert(unknown.credential, 'loss keeps credentials for durable recovery');
        assert.equal(f.calls.filter(c => c.path === '/internal/v1/inference' && c.requestId === inflightStep.request_id).length, 1);
        f.setInferenceResult(inflightStep.request_id, '失锁后确认原请求完成。');
        const replacement = await f.startWorker();
        await f.until(async () => (await f.db.query('SELECT status FROM generation_jobs WHERE id=$1', [inflight.id])).rows[0].status === 'completed');
        assert.equal((await f.db.query('SELECT request_id FROM generation_steps WHERE job_id=$1', [inflight.id])).rows[0].request_id, inflightStep.request_id);
        const recoveryStep = await step(pending.id);
        const before = (await f.db.query('SELECT lease_owner,lease_until,request_id FROM generation_jobs WHERE id=$1', [pending.id])).rows[0];
        const killedAt = Date.now(); await f.stop(replacement.child, 'SIGKILL');
        f.setInferenceResult(recoveryStep.request_id);
        const recovered = await f.startWorker();
        await delay(1000);
        assert.equal((await f.db.query('SELECT lease_owner FROM generation_jobs WHERE id=$1', [pending.id])).rows[0].lease_owner, before.lease_owner, 'replacement must honor outstanding lease');
        await f.until(async () => (await f.db.query('SELECT status FROM generation_jobs WHERE id=$1', [pending.id])).rows[0].status === 'completed', 65000);
        assert(Date.now() - killedAt > 35000, 'test must wait for original 45s lease; no shortened business timing');
        const after = (await f.db.query('SELECT * FROM generation_jobs WHERE id=$1', [pending.id])).rows[0];
        assert.equal(after.request_id, before.request_id);
        const steps = (await f.db.query('SELECT request_id FROM generation_steps WHERE job_id=$1', [pending.id])).rows;
        assert.equal(steps.length, 1); assert.equal(steps[0].request_id, recoveryStep.request_id);
        const attempts = f.calls.filter(c => c.path === '/internal/v1/inference' && c.requestId === recoveryStep.request_id);
        assert.equal(attempts.length, 2, 'gateway replay must use same durable request identity after crash');
        assert.equal(recovered.child.exitCode, null);
    } finally { for (const close of cleanup.reverse()) await close(); }
}, 110000);

test('real processes: lost durable notifications still revoke idle sockets and stop worker on heartbeat', async () => {
    const cleanup: (() => Promise<void>)[] = [], sockets: WebSocket[] = [];
    try {
        const f = await deploymentRuntime({ after: fn => cleanup.push(fn) }, { holdInference: true });
        const a = f.clients[0]!.base, b = f.clients[1]!.base, origin = 'http://127.0.0.1';
        const login = await f.request(a, 'POST', '/api/v1/auth/exchange', { sk: f.token() }, { headers: { Origin: origin } });
        assert.equal(login.status, 200, JSON.stringify(login));
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        const ws = new WebSocket(b.replace('http:', 'ws:') + '/api/v1/ws', 'xinban.business.v1', { headers: { Origin: origin, Cookie: cookie } });
        sockets.push(ws); await once(ws, 'open');
        const ready = once(ws, 'message'); ws.send(JSON.stringify({ type: 'authenticate' }));
        assert.equal(JSON.parse(String((await ready)[0])).type, 'session.ready');
        const closed = once(ws, 'close'), started = Date.now();
        // Commit the durable revocation without publishing its best-effort hint.
        // This models a lost NOTIFY, without relying on reconnect races.
        await f.db.query('DELETE FROM browser_sessions');
        const result = await Promise.race([closed, delay(7000).then(() => { throw Error('idle websocket did not revoke without notification'); })]);
        assert.equal(result[0], 1008); assert(Date.now() - started < 7000);
        await f.startWorker();
        const submitted = await f.request(a, 'POST', '/api/v1/assist/polish', { text: 'LOST_CANCEL_HINT' });
        assert.equal(submitted.status, 202);
        let requestId: string;
        await f.until(async () => {
            requestId = (await f.db.query('SELECT request_id FROM generation_steps WHERE job_id=$1', [submitted.body.id])).rows[0]?.request_id;
            return requestId && f.calls.some(c => c.path === '/internal/v1/inference' && c.requestId === requestId);
        });
        // No job notification accompanies this committed cancellation. Observe
        // actual upstream transport abort, not merely the durable state change.
        await f.db.query("UPDATE generation_jobs SET status='cancelled',credential=NULL WHERE id=$1", [submitted.body.id]);
        await f.until(() => f.transportClosed.has(requestId!), 14000);
        const next = await f.request(a, 'POST', '/api/v1/assist/polish', { text: 'AFTER_LOST_HINT' });
        assert.equal(next.status, 202);
        await f.until(async () => (await f.db.query('SELECT count(*)::int AS n FROM generation_steps WHERE job_id=$1', [next.body.id])).rows[0].n === 1, 14000);
        assert.equal((await f.db.query('SELECT status FROM generation_jobs WHERE id=$1', [submitted.body.id])).rows[0].status, 'cancelled');
        assert.equal(f.calls.filter(c => c.path === `/gateway/v1/requests/${requestId!}/cancel`).length, 0, 'lost hint/heartbeat must not synthesize another upstream cancel');
    } finally { for (const ws of sockets) ws.terminate(); for (const close of cleanup.reverse()) await close(); }
}, 35000);

test('known baseline limitation: repeated cancel replay repeats upstream cancel in both legacy and split', async () => {
    const cleanup: (() => Promise<void>)[] = [];
    try {
        let calls = 0, started = false;
        assert.notEqual(process.env.XYUNO_SPLIT_ENDPOINTS, '1', 'baseline must use legacy execution');
        const legacy = await endpointFixture({ after: (fn: () => Promise<void>) => cleanup.push(fn) }, 'cancel-replay-baseline', {
            inference: { budget: async () => ({ budget: 12000, promptBudget: 9100, inputBudget: 2900, applicationCharacters: 0 }),
                cancel: async () => { calls++; }, generate: async (_account: unknown, _request: unknown, settings: any) => {
                    started = true; return new Promise((_resolve, reject) => settings.signal.addEventListener('abort', () => reject(settings.signal.reason), { once: true }));
                } },
        });
        const legacyTask = await legacy.call('POST', '/api/v1/assist/polish', { text: 'BASELINE_REPEAT' }, { status: 202 });
        const f = await deploymentRuntime({ after: fn => cleanup.push(fn) }, { holdInference: true });
        await f.until(() => started);
        const key = randomUUID();
        await Promise.all(Array.from({ length: 8 }, () => legacy.call('POST', `/api/v1/tasks/${legacyTask.id}/cancel`, {}, { key })));
        assert.equal(calls, 8, 'characterizes existing repeated external side effects; not exactly-once acceptance');
        await f.startWorker();
        const task = await f.request(f.clients[0]!.base, 'POST', '/api/v1/assist/polish', { text: 'SPLIT_REPEAT' });
        assert.equal(task.status, 202);
        let requestId: string;
        await f.until(async () => {
            requestId = (await f.db.query('SELECT request_id FROM generation_steps WHERE job_id=$1', [task.body.id])).rows[0]?.request_id;
            return requestId && f.calls.some(c => c.path === '/internal/v1/inference' && c.requestId === requestId);
        });
        const repeated = await Promise.all(Array.from({ length: 8 }, (_, i) => f.request(f.clients[i % 2]!.base, 'POST', `/api/v1/tasks/${task.body.id}/cancel`, {}, { key })));
        assert(repeated.every(r => r.status === 200 && r.body.status === 'cancelled'));
        const splitCalls = f.calls.filter(c => c.path === `/gateway/v1/requests/${requestId!}/cancel`).length;
        assert.equal(splitCalls, calls);
        console.log(JSON.stringify({ knownLimitation: 'cancel-replay-external-side-effects', concurrentRequests: 8, legacyUpstreamCancels: calls, splitUpstreamCancels: splitCalls, exactlyOnce: false }));
    } finally { for (const close of cleanup.reverse()) await close(); }
}, 45000);
