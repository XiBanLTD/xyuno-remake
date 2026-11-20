import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { bootstrapLegacyPlatform } from './helpers/legacy-platform.js';
import { previewUpstreamFixture } from './helpers/preview-upstream.js';
import { createManagementServer, type ManagementServerOptions } from '../src/runtime/server.js';

test('complete control plane HTTP: account/APP/SK/registration writes, signed synchronization and real WS preview', { timeout: 120000 }, async t => {
    const temp = temporaryPostgres(), pool = new pg.Pool(temp.config), directory = mkdtempSync(join(tmpdir(), 'xyuno-control-http-'));
    let app: ReturnType<typeof createManagementServer> | undefined;
    let upstream: http.Server | undefined;
    t.after(async () => { await app?.close(); if (upstream) { upstream.closeAllConnections(); await new Promise<void>(r => upstream!.close(() => r())); } await pool.end(); temp.close(); rmSync(directory, { recursive: true, force: true }); });
    const legacy = await bootstrapLegacyPlatform(pool, directory, temp.config);
    await pool.query(readFileSync(new URL('../../xinyuzhou-api/backend/billing/002_billing.sql', import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS public.gw_requests(id TEXT,tenant_id TEXT,user_id TEXT,key_id TEXT,status TEXT,error_code TEXT,created_at timestamptz)');
    const ws = await previewUpstreamFixture(t);
    const apps = new Map<string, Record<string, any>>([['app_t_parent', { ai_app_code: 'app_t_parent', name: 'parent', timbre_code: 'cosyvoice-v1-preset', llm_variable: {} }]]);
    const calls: string[] = [];
    upstream = http.createServer(async (req, res) => {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw), path = req.url!; calls.push(path);
        let data: unknown;
        if (path === '/sn/query/info/get') data = body.sn_list.map((sn: string) => ({ sn, status: 'activated', biz_status: 'available', app_key: 'fixture-license', sku_code: 'sku' }));
        else if (path === '/app/management/getBySn') data = [...apps.values()].slice((body.page_index - 1) * 20, body.page_index * 20);
        else if (path === '/app/management/get') data = apps.get(body.ai_app_code);
        else if (path === '/app/management/create') { const code = 'app_u_' + randomUUID().replaceAll('-', ''); data = { ...body, ai_app_code: code }; apps.set(code, data as any); }
        else if (path === '/app/management/update') { data = { ...apps.get(body.ai_app_code), ...body }; apps.set(body.ai_app_code, data as any); }
        else if (path === '/app/management/delete') { apps.delete(body.ai_app_code); data = {}; }
        else if (path === '/app/memory/delete') data = {};
        else if (path === '/agent/voice/create') data = 'cosyvoice-v1-' + randomUUID();
        else if (path === '/agent/voice/delete') data = true;
        else { res.writeHead(404); res.end('{}'); return; }
        res.end(JSON.stringify({ success: true, code: '20000001', request_id: 'controlled', data }));
    });
    upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
    const options: ManagementServerOptions = {
        postgres: temp.config, rootToken: 'root-control-http', secrets: ['fixture-license', 'enterprise-secret'],
        bootstrap: { settings: {}, voices: ['cosyvoice-v1-preset'], clientUrl: '', promptVariable: 'system', configuredSnCount: 1 },
        control: {
            stateDirectory: directory, sqlitePath: join(directory, 'journal.sqlite'), namespace: 'test',
            resourceManager: { appId: 'enterprise', appKey: 'enterprise-secret', baseUrl: 'http://127.0.0.1:' + (upstream.address() as { port: number }).port },
            pairs: [{ sn: 'SN_HTTP', license: 'fixture-license' }], sku: 'sku', appCode: 'app_t_parent', customVariable: 'system',
            platform: { deviceSecretFile: legacy.path + '.sk-key', registrationAppId: '', runtimeRoutes: { appId: 'enterprise', bySn: { SN_HTTP: { license: 'fixture-license' } }, deviceCode: 'fixture', conversationVariable: 'conversation' } },
            voices: { systemCodes: ['cosyvoice-v1-preset'] }, businessVoices: { lazyVoice: true, snapshotVoice: false }, benchmarkReportPath: join(directory, 'absent-report.json'),
            preview: { taskStateDirectory: join(directory, 'tasks'), settings: { app_id: 'enterprise', app_code: 'app_t_parent', conversation_variable: 'conversation' }, presets: ['cosyvoice-v1-preset'], downloadFormat: 'pcm', downloadRate: 16000, snapshotMode: false, websocketUrl: ws.url, ffmpegRunner: ws.ffmpegRunner },
        },
    };
    app = createManagementServer(options); await app.ready;
    assert.throws(() => createManagementServer(options), /已有管理端/);
    app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
    const base = 'http://127.0.0.1:' + (app.server.address() as { port: number }).port;
    const tested = new Set<string>();
    async function request(path: string, body?: unknown, token = 'root-control-http') {
        const method = body === undefined ? 'GET' : 'POST'; tested.add(method + ' ' + path.split('?')[0]);
        const response = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
        const type = response.headers.get('content-type') ?? '';
        return { status: response.status, body: type.includes('json') ? await response.json() as any : Buffer.from(await response.arrayBuffer()), type };
    }
    async function ok(path: string, body?: unknown, status = 200, token?: string) { const reply = await request(path, body, token); assert.equal(reply.status, status, path + ': ' + JSON.stringify(reply.body)); return reply.body; }
    async function poll(path: string) { const deadline = Date.now() + 15000; while (true) { const value = await ok(path); if (!['running', 'pending'].includes(value.job.state)) return value.job; if (Date.now() > deadline) throw Error('poll timeout ' + path); await new Promise(r => setTimeout(r, 20)); } }
    await ok('/api/bootstrap'); await ok('/api/benchmark');
    const dealer = await ok('/api/access', { action: 'create_dealer', name: 'HTTP account' });
    await ok('/api/access', { action: 'set_plan', dealer_id: dealer.dealer_id, concurrency: 20, concurrency_editable: true });
    await ok('/api/access', { action: 'set_plan', dealer_id: dealer.dealer_id, concurrency: 12 }, 200, dealer.issued_login);
    const application = await ok('/api/access', { action: 'create_application', name: 'HTTP application', config: { timbre_code: 'cosyvoice-v1-preset', voice_codes: ['cosyvoice-v1-preset'] } });
    assert(application.sync?.job?.id); assert.equal((await poll('/api/sync?job_id=' + application.sync.job.id)).state, 'completed');
    const device = await ok('/api/access', { action: 'create_device', app_id: application.app_id, name: 'HTTP SK' });
    assert.equal((await ok('/api/access', { action: 'reveal_device_key', device_id: device.device_id })).issued_sk, device.issued_sk);
    const identity = await ok('/api/internal/resolve', { api_key: device.issued_sk });
    const routes = await ok('/api/internal/runtime-routes', { api_key: device.issued_sk, configuration_id: identity.binding.default_configuration_id });
    assert.equal(routes.routes[0].license_key, 'fixture-license', 'private internal response must retain license');
    assert.equal((await request('/api/internal/web-registration', { subject: 'xyr_' + 'a'.repeat(64) })).status, 503);
    // Restart with explicit configured registration APP; all state/key/DB remain unchanged.
    await app.close(); options.control!.platform.registrationAppId = application.app_id;
    app = createManagementServer(options); await app.ready;
    const port = Number(new URL(base).port); app.server.listen(port, '127.0.0.1'); await once(app.server, 'listening');
    const registration = await ok('/api/internal/web-registration', { subject: 'xyr_' + 'a'.repeat(64) });
    assert.deepEqual(await ok('/api/internal/web-registration', { subject: 'xyr_' + 'a'.repeat(64) }), registration);
    await ok('/api/access'); await ok('/api/access/detail?kind=account&id=' + dealer.dealer_id);
    await ok('/api/developer/database?table=accounts'); assert.equal((await request('/api/developer/guide')).type, 'text/html; charset=utf-8');
    await ok('/api/licenses'); await ok('/api/apps'); const route = routes.routes[0];
    await ok('/api/app?sn=SN_HTTP&code=' + route.app_code); await ok('/api/audit');
    const draft = await ok('/api/drafts', { sn: 'SN_HTTP', app_code: route.app_code, revision: 0, fields: { prologue: 'HTTP saved' } });
    const pushed = await ok('/api/sync', { action: 'push', sn: 'SN_HTTP', app_code: route.app_code, revision: draft.draft.revision }, 202);
    assert.equal((await poll('/api/sync?job_id=' + pushed.job.id)).state, 'completed');
    const operation = { operation_id: randomUUID(), action: 'clear_memory', sn: 'SN_HTTP', app_code: route.app_code, confirm: route.app_code };
    assert.equal((await ok('/api/operations', operation)).status, 'completed');
    assert.equal((await ok('/api/operations', operation)).replayed, true);
    assert.equal((await request('/api/operations/reconcile', {})).status, 400);
    await ok('/api/voices');
    const voiceId = randomUUID(); await ok('/api/voices', { operation_id: voiceId, name: 'HTTP voice', model: 'cosyvoice-v1', audio_file_url: 'https://fixture.invalid/audio.wav' }, 202);
    const voice = await poll('/api/voices?job_id=' + voiceId); assert.equal(voice.state, 'completed');
    const previewId = randomUUID(); await ok('/api/voices/preview', { operation_id: previewId, voice_code: 'cosyvoice-v1-preset' }, 202);
    assert.equal((await poll('/api/voices/preview?job_id=' + previewId)).state, 'completed');
    const audio = await request('/api/voices/preview/audio?job_id=' + previewId); assert.equal(audio.status, 200); assert.equal(audio.body.subarray(0, 4).toString(), 'RIFF');
    await ok('/api/voices/bindings'); assert.equal((await request('/api/voices/bindings/reconcile', {})).status, 400);
    await ok('/api/internal/business-voices', { api_key: device.issued_sk, request: { action: 'list' } });
    assert.equal((await request('/api/internal/role-images', { api_key: device.issued_sk, request: { action: 'upload', data: 'AA==' } })).status, 503);
    const deletion = randomUUID(); await ok('/api/voices/delete', { operation_id: deletion, voice_code: voice.voice_code, confirm: voice.voice_code }, 202);
    assert.equal((await poll('/api/voices/delete?job_id=' + deletion)).state, 'completed');
    await ok('/api/access', { action: 'configure_device', device_id: device.device_id, assignment_version: 1, name: 'updated' });
    await ok('/api/access', { action: 'delete_device_key', device_id: device.device_id });
    assert.equal((await request('/api/internal/resolve', { api_key: device.issued_sk })).status, 401);
    assert(calls.includes('/app/management/create')); assert(ws.actions.includes('start_task'));
    assert.equal(tested.size, 30, 'all JSON/binary routes except upload covered; successful upload is a separate OSS fixture');
});
