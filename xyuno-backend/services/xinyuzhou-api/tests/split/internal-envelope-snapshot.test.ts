import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type Express } from 'express';
import { caseListener } from '../../src/api/cases/archive-listener.js';
import { registerCaseEnrichment } from '../../src/api/cases/enrichment.js';
import { generationIngress } from '../../src/api/cases/generation.js';
import { registerCaseResults } from '../../src/api/cases/case-results.js';
import { registerGenerationNotifications } from '../../src/api/cases/generation-notifications.js';
import { BusinessError } from '../../src/api/errors.js';
import { registerIngestMetrics } from '../../src/api/ingest/ingest-metrics.js';
import { registerIngestSettings } from '../../src/api/ingest/ingest-settings.js';
import { registerUserSummaryIngest } from '../../src/api/ingest/user-summaries.js';
import { adminListener } from '../../src/api/review-http.js';
import { registerModeration } from '../../src/api/security-audit/moderation.js';
import { moderationListener } from '../../src/api/security-audit/moderation-listener.js';
import { registerTaxonomy } from '../../src/api/taxonomy.js';
import { BusinessError as RuleError } from '../../src/business/rules.js';
import { generationCaseResultsPath } from '../../src/shared/generation-case-results.js';
import { generationNotificationsPath } from '../../src/shared/generation-notifications.js';

// Byte-for-byte snapshot of every internal-envelope response the listeners write (T9, docs/BACKEND_ARCHITECTURE_TODO.md).
// The requests go over a raw socket to the real listener assemblies, so the status line, every header in order and the
// body bytes are recorded exactly as the server wrote them. Only `Date` and the random `X-Request-Id` are normalised.
// Node and Bun serve through different `http` implementations, but every recorded probe came out identical on both, so one
// golden file is checked under both runtimes (`bun test` and `node --import tsx --test`). Should a runtime ever differ,
// give that probe a per-runtime entry rather than loosening the comparison. Regenerate only after a deliberate protocol
// change, and confirm the other runtime still passes:
//   UPDATE_ENVELOPE_GOLDEN=1 node --import tsx --test tests/split/internal-envelope-snapshot.test.ts
// The probes also cover envelopes without `message` (moderation) and the other exclusions, to show they stay untouched.
const runtime = process.versions.bun ? 'bun' : 'node';
const goldenUrl = new URL('../fixtures/internal-envelope.golden.json', import.meta.url);

const caseToken = 'c'.repeat(32), adminToken = 'a'.repeat(32), moderationToken = 'm'.repeat(32);
const creditSecret = 's'.repeat(32), tenantToken = 't'.repeat(32);
const actor = Buffer.from(JSON.stringify({ id: 'op-1', role: 'superadmin', tenant_id: null })).toString('base64url');
const caseAuth = { Authorization: 'Bearer ' + caseToken };
const adminAuth = { Authorization: 'Bearer ' + adminToken, 'X-Review-Actor': actor };
const moderationAuth = { Authorization: 'Bearer ' + moderationToken };
const jsonType = { 'Content-Type': 'application/json' };
const ids = { gen: 'gen_' + 'a'.repeat(64), event: '11111111-2222-3333-4444-555555555555' };
const identity = {
    operation_id: 'op-1', request_id: 'req-1', tenant_id: 't-1', account_id: 'a-1', model_id: 'm-1',
    model_version: 'v1', policy_ref: 'policy-1', direction: 'input',
};
const caseEvent = {
    domain: 'review', event_id: 'e1', case_id: 'c1', attempt_id: 'a1', tenant_id: 't1', account_id: 'u1', status: 'pending',
    version: '1', submitted_at: '2026-01-01T00:00:00.000Z', recorded_at: '2026-01-01T00:00:00.000Z', evidence: {}, outcome: {},
};

// One switch per probe tells the stub services how to fail; it is reset before every probe.
const state = { fail: '' };
const failWith = (where: string) => {
    if (state.fail !== where) return;
    throw new Error('stub failure at ' + where);
};
function ruleOrFail(where: string) {
    if (state.fail === where + ':rule') throw new RuleError('missing', 'item_missing', '条目不存在。');
    failWith(where);
}

const taxonomy = {
    list: async () => { ruleOrFail('taxonomy'); return { items: [{ id: 't1', name: '甲', aliases: ['x'] }], version: 'v1' }; },
    forClient: async () => { ruleOrFail('taxonomy'); return { items: [{ id: 't1', name: '甲', aliases: ['x'] }], version: 'v1' }; },
};
const settings = { forClient: async () => { failWith('settings'); return { revision: 1, stats_interval_minutes: 15, batch_items: 500 }; } };
const metrics = {
    receive: async (body: unknown, sender: string, dryRun: boolean) => { ruleOrFail('metrics'); return [{ sender, dryRun, body }]; },
    receiveCheckpoints: async (body: unknown, sender: string) => { failWith('checkpoints'); return [{ sender, body }]; },
};
const summaries = { receive: async (items: unknown, dryRun: boolean) => { failWith('summaries'); return [{ dryRun, items }]; } };
const workflows = {
    generationCaseResults: async (tenant: unknown, list: unknown) => { ruleOrFail('results'); return { tenant, list }; },
    caseResult: async (domain: string, caseId: string, attempt: unknown, tenant: unknown) => { failWith('results'); return { domain, caseId, attempt, tenant }; },
};
const moderation = {
    policy: (ref: string) => ref === 'known' ? { mode: 'block' } : undefined,
    check: async () => { failWith('moderation'); return { allowed: true }; },
    recordBlock: async () => {}, recordUnavailable: async () => {},
};
const enrichment = { load: async (domain: string, list: string[]) => { failWith('enrichment'); return list.map(id => ({ domain, id })); } };

function caseServer() {
    return caseListener(caseToken, async (_event, node) => {
        if (state.fail === 'receive') throw new Error('stub failure at receive');
        if (state.fail === 'receive:rule') throw new RuleError('conflict', 'case_conflict', '案卷冲突。');
        void node;
    }, (app: Express) => {
        const ready = async () => { failWith('ready'); };
        registerModeration(app, moderation as never, ready);
        registerTaxonomy(app, taxonomy as never, ready);
        registerUserSummaryIngest(app, summaries as never, ready);
        registerIngestMetrics(app, metrics as never, ready);
        registerIngestSettings(app, settings as never, ready);
        registerCaseResults(app, workflows as never, ready);
        registerGenerationNotifications(app, async (tenant, node, request) => { failWith('notifications'); return { tenant, node, request }; }, ready);
    });
}
function adminServer() {
    const intake = generationIngress({ tenantA: tenantToken }, [adminToken, caseToken],
        async (tenant, body) => { failWith('submit'); if (state.fail === 'submit:business') throw new BusinessError(409, 'duplicate_submission', '重复提交。'); return { tenant, body }; },
        async (tenant, account, key, data, audio) => { failWith('stage'); return { tenant, account, key, data, audio }; },
        async (tenant, list) => { failWith('lookup'); return { tenant, list }; },
        async (tenant, node, request) => { failWith('notify'); return { tenant, node, request }; });
    return adminListener(adminToken, async input => {
        if (state.fail === 'handle:undefined') return undefined;
        if (state.fail === 'handle:retry') throw new BusinessError(429, 'rate_limited', '请求过于频繁。', { retry_after: 7 });
        if (state.fail === 'handle:revision') throw new BusinessError(409, 'revision_conflict', '内容已修改。', { revision: 3 });
        if (state.fail === 'handle:business') throw new BusinessError(403, 'permission_denied', '没有权限。');
        failWith('handle');
        return { path: input.path, method: input.method, actor: input.actor, body: input.body };
    }, false, app => registerCaseEnrichment(app, Promise.resolve(), enrichment as never), intake, creditSecret,
    async (operator, after) => { failWith('support'); return { operator, after }; },
    async (model, reference) => {
        if (model === 'missing') throw new BusinessError(404, 'price_missing', '价格不存在。');
        failWith('price');
        return { model, reference };
    });
}
// The generation ingress is an Express app mixin; on a bare app Express still adds its ETag, which the listeners switch off.
function bareServer() {
    const app = express();
    generationIngress({ tenantA: tenantToken }, [], async (tenant, body) => { failWith('submit'); return { tenant, body }; }, async () => null)(app);
    return createServer(app);
}
function moderationServer() {
    return moderationListener(moderationToken, moderation as never, async () => { failWith('ready'); });
}

type Probe = {
    name: string; method: string; path: string; headers?: Record<string, string>; body?: string | Buffer;
    fail?: string; directAuthorization?: 'client-to-business' | 'business-to-client';
};
const post = (name: string, path: string, headers: Record<string, string>, body: unknown, extra: Partial<Probe> = {}): Probe =>
    ({ name, method: 'POST', path, headers: { ...headers, ...jsonType }, body: typeof body === 'string' ? body : JSON.stringify(body), ...extra });
const get = (name: string, path: string, headers: Record<string, string>, extra: Partial<Probe> = {}): Probe =>
    ({ name, method: 'GET', path, headers, ...extra });
const oversize = (bytes: number) => Buffer.from('{"items":"' + 'x'.repeat(bytes) + '"}');

const caseProbes: Probe[] = [
    // internal-token-auth
    get('case/auth-missing', '/internal/v1/case-events', {}),
    get('case/auth-wrong', '/internal/v1/taxonomy', { Authorization: 'Bearer ' + 'x'.repeat(32) }),
    // communication-check and the peer-node header
    post('case/communication-check', '/internal/v1/communication-check', caseAuth, {}),
    post('case/communication-check-peer', '/internal/v1/communication-check', { ...caseAuth, 'x-xyuno-peer-node': 'node-1' }, {}),
    post('case/peer-node-invalid', '/internal/v1/communication-check', { ...caseAuth, 'x-xyuno-peer-node': 'bad node!' }, {}),
    // case events
    post('case/events-ok', '/internal/v1/case-events', { ...caseAuth, 'x-xyuno-peer-node': 'node-1' }, caseEvent),
    post('case/events-invalid', '/internal/v1/case-events', caseAuth, {}),
    post('case/events-malformed-json', '/internal/v1/case-events', caseAuth, '{'),
    post('case/events-receive-error', '/internal/v1/case-events', caseAuth, caseEvent, { fail: 'receive' }),
    post('case/events-receive-rule-error', '/internal/v1/case-events', caseAuth, caseEvent, { fail: 'receive:rule' }),
    get('case/not-found', '/internal/v1/nothing', caseAuth),
    // taxonomy
    get('case/taxonomy-snapshot', '/internal/v1/taxonomy/snapshot', caseAuth),
    get('case/taxonomy-snapshot-error', '/internal/v1/taxonomy/snapshot', caseAuth, { fail: 'taxonomy' }),
    get('case/taxonomy-snapshot-rule-error', '/internal/v1/taxonomy/snapshot', caseAuth, { fail: 'taxonomy:rule' }),
    get('case/taxonomy-client', '/internal/v1/taxonomy?scope=character&surface=create', caseAuth),
    get('case/taxonomy-client-invalid-query', '/internal/v1/taxonomy?foo=1', caseAuth),
    get('case/taxonomy-client-error', '/internal/v1/taxonomy?scope=story&surface=discover', caseAuth, { fail: 'taxonomy' }),
    // ingest
    get('case/ingest-settings', '/internal/v1/ingest/settings', caseAuth),
    get('case/ingest-settings-error', '/internal/v1/ingest/settings', caseAuth, { fail: 'settings' }),
    post('case/ingest-metrics', '/internal/v1/ingest/metrics', { ...caseAuth, 'x-xyuno-peer-node': 'node-1' }, { items: [{ a: 1 }] }),
    post('case/ingest-metrics-dry-run', '/internal/v1/ingest/metrics?dry_run=1', caseAuth, { items: [] }),
    post('case/ingest-metrics-invalid', '/internal/v1/ingest/metrics', caseAuth, { other: 1 }),
    post('case/ingest-metrics-rule-error', '/internal/v1/ingest/metrics', caseAuth, { items: [] }, { fail: 'metrics:rule' }),
    post('case/ingest-metrics-too-large', '/internal/v1/ingest/metrics', caseAuth, oversize(1024 * 1024 + 16).toString()),
    post('case/ingest-checkpoints', '/internal/v1/ingest/checkpoints', caseAuth, { items: [{ b: 2 }] }),
    post('case/ingest-checkpoints-error', '/internal/v1/ingest/checkpoints', caseAuth, { items: [] }, { fail: 'checkpoints' }),
    post('case/ingest-checkpoints-too-large', '/internal/v1/ingest/checkpoints', caseAuth, oversize(256 * 1024 + 16).toString()),
    post('case/ingest-entities', '/internal/v1/ingest/entities', caseAuth, { items: [{ c: 3 }] }),
    post('case/ingest-entities-invalid', '/internal/v1/ingest/entities', caseAuth, { items: [], extra: 1 }),
    post('case/ingest-entities-error', '/internal/v1/ingest/entities', caseAuth, { items: [] }, { fail: 'summaries' }),
    // case results and generation notifications
    post('case/results-generation', generationCaseResultsPath, caseAuth, { tenant_id: 't1', ids: ['a'] }),
    post('case/results-generation-unknown-field', generationCaseResultsPath, caseAuth, { other: 1 }),
    post('case/results-generation-rule-error', generationCaseResultsPath, caseAuth, { tenant_id: 't1', ids: [] }, { fail: 'results:rule' }),
    get('case/results-case', '/internal/v1/case-results/review/c1?attempt_id=a1&tenant_id=t1', caseAuth),
    get('case/results-case-invalid', '/internal/v1/case-results/review/c1?attempt_id=a1&attempt_id=a2', caseAuth),
    get('case/results-case-error', '/internal/v1/case-results/review/c1', caseAuth, { fail: 'results' }),
    post('case/notifications', generationNotificationsPath, caseAuth, { tenant_id: 't1', node_id: 'n1', request: { ids: [ids.gen] } }),
    post('case/notifications-invalid', generationNotificationsPath, caseAuth, { tenant_id: 't1', node_id: 'n1', request: { ids: [] } }),
    // direct authorization
    post('case/direct-authorization-refused', '/internal/v1/ingest/metrics', caseAuth, { items: [] }, { directAuthorization: 'client-to-business' }),
    post('case/direct-authorization-probe', '/internal/v1/communication-check', caseAuth, {}, { directAuthorization: 'client-to-business' }),
    // Untouched on purpose: moderation envelopes carry no `message`.
    get('case/moderation-policy', '/internal/v1/guardrail-policies/known', caseAuth),
    post('case/moderation-check', '/internal/v1/inference-moderation', caseAuth, { ...identity, text: 'hello' }),
];

const adminPath = '/internal/v1/business-admin/product/things';
const adminProbes: Probe[] = [
    get('admin/auth-missing', adminPath, {}),
    get('admin/auth-wrong', adminPath, { Authorization: 'Bearer ' + 'x'.repeat(32) }),
    post('admin/communication-check', '/internal/v1/communication-check', adminAuth, {}),
    get('admin/route-ok', adminPath + '?x=1', adminAuth),
    post('admin/route-post-ok', adminPath, adminAuth, { name: '甲' }),
    get('admin/route-secret-cache-control', '/internal/v1/business-admin/product/cdk', adminAuth),
    get('admin/route-data-undefined', adminPath, adminAuth, { fail: 'handle:undefined' }),
    get('admin/route-business-error', adminPath, adminAuth, { fail: 'handle:business' }),
    get('admin/route-retry-after', adminPath, adminAuth, { fail: 'handle:retry' }),
    get('admin/route-revision', adminPath, adminAuth, { fail: 'handle:revision' }),
    get('admin/route-plain-error', adminPath, adminAuth, { fail: 'handle' }),
    get('admin/route-unowned-path', '/internal/v1/nothing', adminAuth),
    get('admin/route-no-actor', adminPath, { Authorization: 'Bearer ' + adminToken }),
    post('admin/malformed-json', adminPath, adminAuth, '{'),
    post('admin/too-large', adminPath, adminAuth, oversize(15 * 1024 * 1024 + 16).toString()),
    get('admin/model-price', '/internal/v1/model-prices/model-1?pricing_ref=r1', adminAuth),
    get('admin/model-price-missing', '/internal/v1/model-prices/missing', adminAuth),
    get('admin/model-price-error', '/internal/v1/model-prices/model-1', adminAuth, { fail: 'price' }),
    get('admin/support-events', '/internal/v1/support-events?after_seq=3', { ...adminAuth, 'X-Support-Operator-Token': 'op-token' }),
    get('admin/support-events-error', '/internal/v1/support-events', adminAuth, { fail: 'support' }),
    post('admin/credit-order-proof-missing', '/internal/v1/credit-grant-orders/execute', adminAuth, { order: 1 }),
    post('admin/credit-order-receipt-proof-missing', '/internal/v1/credit-grant-orders/receipt', adminAuth, {}),
    get('admin/credit-order-get', '/internal/v1/credit-grant-orders/execute', adminAuth),
    get('admin/direct-authorization-refused', adminPath, adminAuth, { directAuthorization: 'business-to-client' }),
    // case enrichment (attached behind express.json)
    post('admin/enrichment', '/internal/v1/case-display', adminAuth, { domain: 'review', ids: ['c1', 'c2'] }),
    post('admin/enrichment-invalid', '/internal/v1/case-display', adminAuth, { domain: 'review', ids: [] }),
    post('admin/enrichment-no-actor', '/internal/v1/case-display', { Authorization: 'Bearer ' + adminToken }, { domain: 'review', ids: ['c1'] }),
    post('admin/enrichment-plain-error', '/internal/v1/case-display', adminAuth, { domain: 'review', ids: ['c1'] }, { fail: 'enrichment' }),
    // generation ingress (mounted before the shared token check)
    post('generation/token-missing', '/internal/v1/generation-reviews', {}, { a: 1 }),
    post('generation/token-wrong', '/internal/v1/generation-reviews', { Authorization: 'Bearer ' + 'x'.repeat(32) }, { a: 1 }),
    post('generation/submit', '/internal/v1/generation-reviews', { Authorization: 'Bearer ' + tenantToken }, { a: 1 }),
    post('generation/submit-business-error', '/internal/v1/generation-reviews', { Authorization: 'Bearer ' + tenantToken }, { a: 1 }, { fail: 'submit:business' }),
    post('generation/submit-plain-error', '/internal/v1/generation-reviews', { Authorization: 'Bearer ' + tenantToken }, { a: 1 }, { fail: 'submit' }),
    post('generation/lookup', '/internal/v1/generation-reviews/lookup', { Authorization: 'Bearer ' + tenantToken }, { ids: ['x'] }),
    post('generation/lookup-unknown-field', '/internal/v1/generation-reviews/lookup', { Authorization: 'Bearer ' + tenantToken }, { other: 1 }),
    post('generation/lookup-plain-error', '/internal/v1/generation-reviews/lookup', { Authorization: 'Bearer ' + tenantToken }, { ids: ['x'] }, { fail: 'lookup' }),
    post('generation/assets', '/internal/v1/generation-assets', { Authorization: 'Bearer ' + tenantToken, 'Idempotency-Key': 'k1' }, { account_id: 'u1', data: 'AAAA', media_type: 'audio/wav' }),
    post('generation/assets-invalid-media', '/internal/v1/generation-assets', { Authorization: 'Bearer ' + tenantToken }, { account_id: 'u1', data: 'AAAA', media_type: 'audio/mp3' }),
    post('generation/assets-plain-error', '/internal/v1/generation-assets', { Authorization: 'Bearer ' + tenantToken }, { account_id: 'u1', data: 'AAAA' }, { fail: 'stage' }),
    post('generation/notifications', generationNotificationsPath, { Authorization: 'Bearer ' + tenantToken }, { ids: [ids.gen], acknowledge: [ids.event] }),
    post('generation/notifications-invalid', generationNotificationsPath, { Authorization: 'Bearer ' + tenantToken }, { ids: [] }),
    post('generation/malformed-json', '/internal/v1/generation-reviews', { Authorization: 'Bearer ' + tenantToken }, '{'),
];

const moderationProbes: Probe[] = [
    get('moderation/auth-missing', '/internal/v1/guardrail-policies/known', {}),
    get('moderation/not-found', '/internal/v1/nothing', moderationAuth),
    get('moderation/communication-check-not-found', '/internal/v1/communication-check', moderationAuth, { method: 'POST' }),
    get('moderation/policy', '/internal/v1/guardrail-policies/known', moderationAuth),
    post('moderation/check', '/internal/v1/inference-moderation', moderationAuth, { ...identity, text: 'hello' }),
    post('moderation/check-malformed-json', '/internal/v1/inference-moderation', moderationAuth, '{'),
    post('moderation/check-too-large', '/internal/v1/inference-moderation', moderationAuth, { ...identity, text: 'x'.repeat(40000) }),
    post('moderation/check-invalid', '/internal/v1/inference-moderation', moderationAuth, {}),
    post('moderation/check-plain-error', '/internal/v1/inference-moderation', moderationAuth, { ...identity, text: 'hello' }, { fail: 'moderation' }),
    post('moderation/blocked', '/internal/v1/inference-moderation/blocked', moderationAuth,
        { ...identity, failure_reason: 'moderation_blocked', occurred_at: '2026-01-01T00:00:00.000Z' }),
    get('moderation/direct-authorization-refused', '/internal/v1/guardrail-policies/known', moderationAuth, { directAuthorization: 'client-to-business' }),
];

const bareProbes: Probe[] = [
    post('bare/generation-submit', '/internal/v1/generation-reviews', { Authorization: 'Bearer ' + tenantToken }, { a: 1 }),
    post('bare/generation-unauthorized', '/internal/v1/generation-reviews', {}, { a: 1 }),
    post('bare/generation-plain-error', '/internal/v1/generation-reviews', { Authorization: 'Bearer ' + tenantToken }, { a: 1 }, { fail: 'submit' }),
];

type Recorded = { head: string[]; body: string; sha256: string };
function raw(port: number, probe: Probe): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const body = typeof probe.body === 'string' ? Buffer.from(probe.body) : probe.body;
        const headers = Object.entries({ ...probe.headers, ...(body ? { 'Content-Length': String(body.length) } : {}) }).map(([k, v]) => `${k}: ${v}\r\n`).join('');
        const socket = connect(port, '127.0.0.1');
        const chunks: Buffer[] = [];
        const timer = setTimeout(() => { socket.destroy(); reject(new Error('timeout: ' + probe.name)); }, 20000);
        // A rejected oversized body may reset the connection after the answer was written; the answer is what counts.
        socket.on('error', () => {});
        socket.on('data', chunk => chunks.push(chunk));
        socket.on('close', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
        socket.write(`${probe.method} ${probe.path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n${headers}\r\n`);
        if (body) socket.write(body);
    });
}
function record(response: Buffer, name: string): Recorded {
    const split = response.indexOf('\r\n\r\n');
    assert.ok(split > 0, 'no response head: ' + name);
    const head = response.subarray(0, split).toString('latin1').split('\r\n').map(line => {
        const [header, ...rest] = line.split(': ');
        const value = rest.join(': ');
        if (/^date$/i.test(header!) && rest.length) return `${header}: <date>`;
        if (/^x-request-id$/i.test(header!) && rest.length) {
            assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'request id: ' + name);
            return `${header}: <uuid>`;
        }
        return line;
    });
    const body = response.subarray(split + 4);
    const normalised = Buffer.concat([Buffer.from(head.join('\r\n') + '\r\n\r\n', 'latin1'), body]);
    return { head, body: body.toString('utf8'), sha256: createHash('sha256').update(normalised).digest('hex') };
}
async function listening(server: Server) {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    return (server.address() as AddressInfo).port;
}
async function closing(server: Server) {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}
async function capture() {
    const directory = mkdtempSync(join(tmpdir(), 'envelope-'));
    const variable = 'XYUNO_DIRECT_API_AUTHORIZATION', previous = process.env[variable];
    const log = console.log, warn = console.warn;
    const servers: [Server, Probe[]][] = [[caseServer(), caseProbes], [adminServer(), adminProbes], [moderationServer(), moderationProbes], [bareServer(), bareProbes]];
    
    const recorded: Record<string, Recorded> = {};
    console.log = () => {}; console.warn = () => {};
    try {
        for (const [server, probes] of servers) {
            const port = await listening(server);
            for (const probe of probes) {
                state.fail = probe.fail ?? '';
                if (probe.directAuthorization) {
                    const file = join(directory, probe.name.replace(/\W/g, '-') + '.json');
                    writeFileSync(file, JSON.stringify({ [probe.directAuthorization]: { allowed: [] } }));
                    process.env[variable] = file;
                } else delete process.env[variable];
                assert.ok(!(probe.name in recorded), 'duplicate probe ' + probe.name);
                recorded[probe.name] = record(await raw(port, probe), probe.name);
            }
        }
    } finally {
        state.fail = '';
        console.log = log; console.warn = warn;
        if (previous === undefined) delete process.env[variable]; else process.env[variable] = previous;
        await Promise.all(servers.map(([server]) => closing(server)));
        rmSync(directory, { recursive: true, force: true });
    }
    return recorded;
}

test(`internal envelope responses are byte-identical to the golden snapshot on ${runtime}`, async () => {
    const actual = await capture();
    if (process.env.UPDATE_ENVELOPE_GOLDEN === '1') {
        writeFileSync(goldenUrl, JSON.stringify(actual, null, 2) + '\n');
        return;
    }
    const golden = JSON.parse(readFileSync(goldenUrl, 'utf8')) as Record<string, Recorded>;
    assert.deepEqual(Object.keys(actual), Object.keys(golden), 'probe list differs from the golden file');
    for (const [name, response] of Object.entries(actual)) assert.deepEqual(response, golden[name], name);
});
