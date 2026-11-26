import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { caseListener } from '../../src/api/cases/archive-listener.js';
import { directAuthorizationVariable } from '../../src/api/direct-authorization.js';

test('the local test switch refuses unauthorized APIs on the receiving server and does nothing when unset', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'xyuno-direct-auth-'));
    t.after(() => { delete process.env[directAuthorizationVariable]; rmSync(dir, { recursive: true, force: true }); });
    const file = join(dir, 'authorization.json');
    const token = 't'.repeat(32), received: string[] = [];
    const server = caseListener(token, async event => { received.push(event.event_id); }, app => {
        app.post('/internal/v1/ingest/entities', (_req, res) => res.json({ code: 'ok', data: {}, message: '成功' }));
        app.get('/internal/v1/ingest/settings', (_req, res) => res.json({ code: 'ok', data: {}, message: '成功' }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
    const call = async (method: string, path: string, body?: unknown) => {
        const res = await fetch('http://127.0.0.1:' + (server.address() as { port: number }).port + path, { method,
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: res.status, body: await res.json() as { code: string } };
    };
    const event = { domain: 'review', event_id: 'e1', case_id: 'c', attempt_id: 'a', tenant_id: 't', account_id: 'x', status: 'pending', version: '1',
        submitted_at: '2026-11-26T00:00:00Z', recorded_at: '2026-11-26T00:00:00Z', evidence: {}, outcome: {} };
    // Unset: the existing behavior, nothing is checked.
    assert.equal((await call('POST', '/internal/v1/case-events', event)).status, 200);
    assert.equal((await call('POST', '/internal/v1/ingest/entities', { items: [] })).status, 200);
    // Set: only the chosen APIs of this direction pass; the probe always answers.
    process.env[directAuthorizationVariable] = file;
    writeFileSync(file, JSON.stringify({ 'client-to-business': { allowed: ['c2b.case.events', 'c2b.ingest.settings'] } }));
    assert.equal((await call('POST', '/internal/v1/case-events', event)).status, 200);
    assert.equal((await call('GET', '/internal/v1/ingest/settings')).status, 200);
    const refused = await call('POST', '/internal/v1/ingest/entities', { items: [] });
    assert.deepEqual([refused.status, refused.body.code], [403, 'api_not_authorized']);
    assert.equal((await call('POST', '/internal/v1/ingest/settings')).status, 403, 'a known path with a method that is not allowed');
    assert.equal((await call('POST', '/internal/v1/communication-check')).status, 200);
    // A direction missing from the file keeps its defaults, and the file is re-read when it changes.
    writeFileSync(file, JSON.stringify({ 'business-to-client': { allowed: [] } }));
    utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    assert.equal((await call('POST', '/internal/v1/ingest/entities', { items: [] })).status, 200);
    writeFileSync(file, JSON.stringify({ 'client-to-business': { allowed: [] } }));
    utimesSync(file, new Date(Date.now() + 10000), new Date(Date.now() + 10000));
    assert.equal((await call('POST', '/internal/v1/case-events', event)).status, 403, 'an empty list refuses everything');
    // Anything unreadable or invalid fails closed instead of allowing everything.
    for (const content of ['not json', JSON.stringify({ 'client-to-business': { allowed: ['c2b.nope'] } }), JSON.stringify({ 'client-to-business': { allowed: ['b2c.accounts.list'] } })]) {
        writeFileSync(file, content); utimesSync(file, new Date(Date.now() + 20000), new Date(Date.now() + 20000));
        assert.equal((await call('POST', '/internal/v1/case-events', event)).status, 403, content);
        assert.equal((await call('POST', '/internal/v1/communication-check')).status, 200);
    }
    process.env[directAuthorizationVariable] = join(dir, 'missing.json');
    assert.equal((await call('POST', '/internal/v1/case-events', event)).status, 403);
    assert.deepEqual(received, ['e1', 'e1'], 'only the two permitted case events reached the handler');
});
