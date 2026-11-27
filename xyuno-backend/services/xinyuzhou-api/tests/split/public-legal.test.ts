import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { legalDocuments, defaultWebappLegalVersion } from '../../src/business/legal/service.js';
import { publicLegal } from '../../src/api/legal.js';
import { createApiRouter, type ApiDependencies } from '../../src/api/router.js';
import { createHttpApp } from '../../src/api/http-app.js';
import { BusinessError } from '../../src/api/errors.js';
import type { HttpRole } from '../../src/api/route-policy.js';

test('published legal documents preserve the existing complete text, source hashes and consent version', () => {
    const published = JSON.parse(readFileSync(new URL('../../../../../xyuno-client/legacy/public/legal.json', import.meta.url), 'utf8'));
    assert.deepEqual(legalDocuments(), published);
    assert.equal(defaultWebappLegalVersion, '2026-11-01-internal-test-1');
    assert.deepEqual(published.documents.map((document: { id: string }) => document.id), ['terms', 'privacy']);
    assert.deepEqual(published.documents.map((document: { blocks: unknown[] }) => document.blocks.length), [126, 66]);
    assert.throws(() => publicLegal('GET', '/api/v1/legal', 'unpublished-next-version'), {
        status: 503, code: 'legal_unavailable',
    });
    assert.equal(legalDocuments().version, published.version, 'mismatched configuration must not relabel the source');
});

async function legalServer(t: { after: (fn: () => Promise<void>) => void }, role: HttpRole, legalVersion?: string) {
    let authenticated = 0;
    const route = createApiRouter({
        // An unresolved readiness barrier proves this static public read does not need the database.
        ready: new Promise<void>(() => {}),
        email: legalVersion ? { config: { legalVersion } } : null,
        identity: { authenticate: async () => { authenticated++; throw Error('legal read must not authenticate'); } },
        product: { routes: [] },
    } as unknown as ApiDependencies, async () => { throw Error('legal read must not dispatch admin'); });
    const app = createHttpApp({ health: async () => false, route }, error => error instanceof BusinessError
        ? { status: error.status, code: error.code, message: error.message } : undefined, role);
    const server = http.createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
    const address = server.address();
    assert(address && typeof address === 'object');
    return { origin: `http://127.0.0.1:${address.port}`, authenticated: () => authenticated };
}

test('Client serves full legal documents without cookies, bearer or database readiness', { timeout: 5000 }, async t => {
    const fixture = await legalServer(t, 'client');
    const response = await fetch(fixture.origin + '/api/v1/legal', { signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), legalDocuments());
    assert.equal(fixture.authenticated(), 0);
    const wrongMethod = await fetch(fixture.origin + '/api/v1/legal', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2000),
    });
    assert.equal(wrongMethod.status, 405);
    assert.equal(fixture.authenticated(), 0);
});

test('unpublished configured versions fail explicitly; administrator entry does not expose Client legal', { timeout: 5000 }, async t => {
    const client = await legalServer(t, 'client', 'unpublished-next-version');
    const unavailable = await fetch(client.origin + '/api/v1/legal', { signal: AbortSignal.timeout(2000) });
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json() as { error: { code: string } }).error.code, 'legal_unavailable');
    for (const role of ['business-admin', 'service-admin'] as const) {
        const admin = await legalServer(t, role);
        const response = await fetch(admin.origin + '/api/v1/legal', { signal: AbortSignal.timeout(2000) });
        assert.equal(response.status, 404);
        assert.equal(admin.authenticated(), 0);
    }
    assert.equal(publicLegal('GET', '/api/v0/legal'), undefined);
    assert.equal(publicLegal('GET', '/app2-api/legal'), undefined);
});
