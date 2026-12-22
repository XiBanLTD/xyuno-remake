import test from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import { createXinyuzhouServer } from '../../src/runtime/server.js';
import { createManagementServer } from '../../../service-admin-server/src/runtime/server.js';

async function listen(server: Server) {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address === 'object');
    return `http://127.0.0.1:${address.port}`;
}
async function close(server: ReturnType<typeof createXinyuzhouServer>) {
    await server.shutdown();
}
async function rejectUpgrade(base: string, path: string, protocol: string) {
    await new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(base.replace('http:', 'ws:') + path, protocol);
        const timer = setTimeout(() => { socket.terminate(); reject(Error('upgrade rejection timeout')); }, 3000);
        socket.on('error', () => {});
        socket.once('unexpected-response', (_request, response) => {
            clearTimeout(timer); response.resume();
            try { assert.equal(response.statusCode, 404); resolve(); } catch (error) { reject(error); }
        });
        socket.once('open', () => { clearTimeout(timer); socket.close(); reject(Error('wrong entry accepted websocket')); });
    });
}
async function authenticateSocket(base: string, path: string, protocol: string, token: string) {
    const socket = new WebSocket(base.replace('http:', 'ws:') + path, protocol);
    socket.on('error', () => {});
    await once(socket, 'open');
    const ready = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('authenticate timeout')), 3000);
        socket.on('message', raw => {
            const frame = JSON.parse(raw.toString());
            if (frame.type === 'session.ready') { clearTimeout(timer); resolve(); }
            else if (frame.type === 'error') { clearTimeout(timer); reject(Error(JSON.stringify(frame))); }
        });
    });
    socket.send(JSON.stringify({ type: 'authenticate', api_key: token }));
    try { await ready; } finally { socket.close(); await once(socket, 'close'); }
}

test('three real Bun HTTP entries share persisted business data and isolate every API surface and websocket', { timeout: 30000 }, async t => {
    // Existing fixture provisions ONLY a disposable PostgreSQL instance and mock
    // upstream; its legacy startup supplies the pre-split schema baseline.
    const f = await endpointFixture(t, 'split-entries');
    const options = { config: f.config, schema: f.db.schema, assetStorage: f.storage };
    assert.throws(() => createXinyuzhouServer({ ...options, role: 'client', config: { ...f.config, legacyMode: undefined, legacyDatabase: '/nonexistent/offline-import-only.sqlite' } }), /completed offline workspace import/);
    const token = randomUUID();
    const a = createXinyuzhouServer({ ...options, role: 'client', caseArchivePeer: f.archivePeer, adminToken:token, drainTimeoutMs: 30 });
    const b = createXinyuzhouServer({ ...options, role: 'client', caseArchivePeer: f.archivePeer });
    assert(a.internal);
    const admin = createXinyuzhouServer({ ...options, role: 'business-admin', adminPeer:{token,origin:await listen(a.internal)} });
    const management = createManagementServer({
        postgres: f.config.postgres, rootToken: 'fixture-python-root', secrets: [],
        bootstrap: { settings: {}, voices: [], clientUrl: 'https://client.invalid', promptVariable: 'test', configuredSnCount: 0 },
        technical: options,
    });
    t.after(async () => { await Promise.all([close(a), close(b), close(admin), management.close()]); });
    await Promise.all([a.business.ready, b.business.ready, admin.business.ready, management.technical!.business.ready]);
    const [clientA, clientB, businessAdmin, serviceAdmin] = await Promise.all([listen(a), listen(b), listen(admin), listen(management.server)]);
    const request = async (base: string, method: string, path: string, token = f.token('alice'), body?: unknown, key = randomUUID()) => {
        const response = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: response.status, body: await response.json() as any, headers: response.headers };
    };
    for (const target of [clientA, clientB]) {
        for (const path of ['/admin/v1/product/overview', '/admin/v1/capabilities', '/admin/v1/tasks', '/admin/v1/actions', '/admin/v1/providers', '/admin/v1/models', '/api/bootstrap'])
            assert.equal((await request(target, 'GET', path, f.token('root'))).status, 404, target + path);
    }
    for (const target of [businessAdmin, serviceAdmin]) {
        for (const path of ['/api/v1/me', '/api/v1/auth/session', '/api/v1/presence', '/api/v1/voices', '/v1/models'])
            assert.equal((await request(target, 'GET', path)).status, 404, target + path);
        assert.equal((await request(target, 'POST', '/v1/chat/completions', f.token('alice'), {})).status, 404);
    }
    for (const path of ['/admin/v1/providers', '/admin/v1/models', '/admin/v1//providers/', '/api/bootstrap'])
        assert.equal((await request(businessAdmin, 'GET', path, f.token('root'))).status, 404);
    for (const path of ['/admin/v1/product/overview', '/admin/v1/capabilities', '/admin/v1/tasks', '/admin/v1/actions'])
        assert.equal((await request(serviceAdmin, 'GET', path, f.token('root'))).status, 404);
    assert.equal((await request(businessAdmin, 'GET', '/admin/v1/product/overview', f.token('root'))).status, 200);
    assert.equal((await request(businessAdmin, 'GET', '/admin/v1/capabilities', f.token('root'))).status, 200);
    assert.equal((await request(serviceAdmin, 'GET', '/admin/v1/providers', f.token('root'))).status, 200);
    assert.equal((await request(serviceAdmin, 'GET', '/admin/v1//providers/', f.token('root'))).status, 200);
    assert.equal((await request(serviceAdmin, 'GET', '/admin/v1/models', f.token('dealer'))).status, 403);
    assert.equal((await request(serviceAdmin, 'GET', '/admin/v1/models', 'fixture-python-root')).status, 401, 'Python root must not bypass Node management auth');
    const bootstrap = await request(serviceAdmin, 'GET', '/api/bootstrap', 'fixture-python-root');
    assert.equal(bootstrap.status, 200); assert.equal(bootstrap.body.principal.id, 'root');
    assert(bootstrap.headers.has('content-security-policy'), 'Python response keeps legacy transport');
    assert.equal((await request(serviceAdmin, 'GET', '/api/access', 'fixture-python-root')).status, 503, 'unmigrated Python routes stay explicit');
    const meA = await request(clientA, 'GET', '/api/v1/me');
    const meB = await request(clientB, 'GET', '/api/v1/me');
    assert.equal(meA.status, 200); assert.equal(meA.body.account_id, meB.body.account_id);
    const key = randomUUID(), body = { kind: 'character', name: 'split fixture', content: { identity: 'test character', opening: 'hello' } };
    const first = await request(clientA, 'POST', '/api/v1/works', f.token('alice'), body, key);
    assert.equal(first.status, 200);
    const replay = await request(clientB, 'POST', '/api/v1/works', f.token('alice'), body, key);
    assert.equal(replay.status, 200); assert.equal(replay.body.id, first.body.id);
    assert.equal((await request(clientB, 'GET', '/api/v1/works/' + first.body.id)).status, 200);
    assert.equal((await request(clientB, 'GET', '/api/v1/works/' + first.body.id, f.token('carol'))).status, 404);
    for (const [path, protocol] of [['/api/v1/ws', 'xinban.business.v1'], ['/api/v1/social/ws', 'xinban.social.v1']]) {
        await authenticateSocket(clientA, path!, protocol!, f.token('alice'));
        await authenticateSocket(clientB, path!, protocol!, f.token('alice'));
        await rejectUpgrade(businessAdmin, path!, protocol!);
        await rejectUpgrade(serviceAdmin, path!, protocol!);
    }
    const originalRoute = a.business.route;
    a.business.route = async (...args) => {
        if (args[1].pathname !== '/api/v1/drain-fixture') return originalRoute(...args);
        args[3].writeHead(200, { 'Content-Type': 'text/plain' });
        args[3].write('pending');
        await new Promise<void>(resolve => args[3].once('close', resolve));
    };
    const stream = await fetch(clientA + '/api/v1/drain-fixture');
    const consumed = stream.text().then(() => false, () => true);
    const started = performance.now();
    await a.shutdown();
    assert(performance.now() - started < 2000, 'slow HTTP connection has a bounded drain');
    assert(await consumed, 'stream transport closes after the configured deadline');
});
