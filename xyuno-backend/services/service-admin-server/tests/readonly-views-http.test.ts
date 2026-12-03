import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { createManagementServer } from '../src/runtime/server.js';

test('independent local views preserve access ownership, inspection pages and sync permissions without secret files or control startup', async t => {
    const temp = temporaryPostgres(), pool = new pg.Pool(temp.config), directory = mkdtempSync(join(tmpdir(), 'xyuno-readonly-views-'));
    const { Database } = createRequire(import.meta.url)('bun:sqlite');
    const sqlitePath = join(directory, 'existing.sqlite3'), sqlite = new Database(sqlitePath);
    sqlite.exec('CREATE TABLE cloud_snapshots(namespace TEXT,kind TEXT,identity TEXT,data TEXT,checked_at TEXT)');
    const snapshot = sqlite.query('INSERT INTO cloud_snapshots VALUES(?,?,?,?,?)');
    snapshot.run('fixture', 'app', 'a', '{"app_key":"must-hide"}', '2026');
    snapshot.run('fixture', 'catalog', 'all', JSON.stringify({ items: [
        { ai_app_code: 'one', accessible_sns: ['sn-a'] }, { ai_app_code: 'two', accessible_sns: ['sn-b'] },
    ], complete: true, queried_sn_count: 2, checked_at: '2026-09-14T00:00:00Z' }), '2026-09-14T00:00:00Z');
    for (const sn of ['sn-a', 'sn-b']) snapshot.run('fixture', 'license', sn, JSON.stringify({ sn, status: 'active' }), '2026-09-14T00:00:00Z');
    sqlite.close();
    await pool.query(`CREATE SCHEMA platform;
        CREATE TABLE platform.accounts(id TEXT PRIMARY KEY,name TEXT,role TEXT,parent_id TEXT,disabled bigint);
        CREATE TABLE platform.access_keys(id TEXT,account_id TEXT,digest TEXT,revoked bigint,expires_at bigint);
        CREATE TABLE platform.dealer_plans(dealer_id TEXT,expires_at bigint,max_apps bigint,max_devices bigint,concurrency bigint,concurrency_max bigint,concurrency_editable bigint,request_quota bigint);
        CREATE TABLE platform.managed_apps(id TEXT,dealer_id TEXT,name TEXT,config TEXT,version bigint,disabled bigint,deleted_at bigint);
        CREATE TABLE platform.devices(id TEXT,dealer_id TEXT,app_id TEXT,name TEXT,overrides TEXT,disabled bigint,expires_at bigint,request_quota bigint,concurrency bigint,assignment_version bigint,legacy bigint);
        CREATE TABLE platform.device_deletions(device_id TEXT);
        CREATE TABLE platform.device_keys(id TEXT,device_id TEXT,expires_at bigint,revoked bigint);
        CREATE TABLE platform.application_routes(app_id TEXT,sn TEXT,code TEXT,synced_version bigint);
        CREATE TABLE platform.application_voice_routes(app_id TEXT,voice_code TEXT,sn TEXT,code TEXT,synced_version bigint);
        CREATE TABLE platform.sync_jobs(id TEXT,actor_id TEXT,target TEXT,state TEXT,message TEXT,created_at TEXT);`);
    await pool.query(`CREATE TABLE platform.app_owners(sn TEXT,code TEXT,creator_id TEXT,config TEXT);`);
    const tokens = { a: 'mk-' + 'a'.repeat(40), b: 'mk-' + 'b'.repeat(40) };
    for (const [id, token] of Object.entries(tokens)) {
        await pool.query("INSERT INTO platform.accounts VALUES($1,$1,'dealer','root',0)", [id]);
        await pool.query('INSERT INTO platform.access_keys VALUES($1,$1,$2,0,9999999999)', [id, createHash('sha256').update(token).digest('hex')]);
        await pool.query('INSERT INTO platform.dealer_plans VALUES($1,0,10,10,2,4,1,0)', [id]);
        await pool.query("INSERT INTO platform.managed_apps VALUES($1,$1,$1,'{}',1,0,0)", [id]);
        await pool.query("INSERT INTO platform.devices VALUES($1,$1,$1,$1,'{}',0,0,0,1,1,0)", [id]);
        await pool.query("INSERT INTO platform.sync_jobs VALUES($1,$1,'{}','completed','done','2026')", [id]);
    }
    const simulatedResourcesFile = join(directory, 'simulated-resources.json'), benchmarkReportPath = join(directory, 'simulated-benchmark.json');
    writeFileSync(simulatedResourcesFile, JSON.stringify({ kind: 'SIMULATED', seed: 'isolated-test-seed',
        voices: Array.from({ length: 9 }, (_, i) => ({ code: 'sim-' + i, name: '模拟音色' + i, model: 'sim-model', creator_id: i % 2 ? 'a' : 'b', shared: i % 3 === 0 })),
        bindings: Array.from({ length: 8 }, (_, i) => ({ id: 'sim-binding-' + i, kind: 'binding', status: 'pending_reconcile', tenant_id: 'a', device_id: 'sim-device-' + i,
            voice: 'sim-' + i, binding_status: 'pending_reconcile', message: '模拟样例', operations: [] })),
    }));
    writeFileSync(benchmarkReportPath, JSON.stringify({ source: 'SIMULATED', users: 12, requests: 120, successful: 116, elapsed_seconds: 24 }));
    const server = createManagementServer({ postgres: temp.config, rootToken: 'test-root', secrets: [],
        bootstrap: { settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 0 },
        readonlyViews: { sqlitePath, simulatedResourcesFile, benchmarkReportPath, catalog: { namespace: 'fixture', configuredSns: ['sn-a', 'sn-b'], draftSource: 'none' } } });
    t.after(async () => { await server.close(); await pool.end(); temp.close(); rmSync(directory, { recursive: true, force: true }); });
    await server.ready;
    await new Promise<void>(resolve => server.server.listen(0, '127.0.0.1', resolve));
    const address = server.server.address(); assert(address && typeof address === 'object');
    const request = async (path: string, token = 'test-root') => {
        const response = await fetch('http://127.0.0.1:' + address.port + path, { headers: { Authorization: 'Bearer ' + token } });
        return { status: response.status, body: response.headers.get('content-type')?.includes('application/json') ? await response.json() as any : await response.text() };
    };
    const access = await request('/api/access'); assert.equal(access.status, 200);
    for (const collection of ['accounts', 'applications', 'devices']) assert.equal(access.body[collection].length, 2);
    const owned = await request('/api/access?dealer_id=b', tokens.a); assert.equal(owned.status, 200);
    assert.deepEqual(owned.body.accounts.map((row: any) => row.id), ['a']);
    assert.deepEqual(owned.body.applications.map((row: any) => row.dealer_id), ['a']);
    assert.deepEqual(owned.body.devices.map((row: any) => row.dealer_id), ['a']);
    const first = await request('/api/developer/database?store=platform&table=accounts&limit=1');
    const second = await request('/api/developer/database?store=platform&table=accounts&limit=1&offset=1');
    assert.equal(first.status, 200); assert.equal(first.body.total, 2); assert.equal(first.body.has_more, true);
    assert.notEqual(first.body.items[0].id, second.body.items[0].id); assert.equal(second.body.has_more, false);
    const filter = await request('/api/developer/database?store=platform&table=accounts&field=id&value=b&limit=1');
    assert.equal(filter.body.total, 1); assert.equal(filter.body.items[0].id, 'b');
    assert.equal((await request('/api/developer/database', tokens.a)).status, 403);
    const upstream = await request('/api/developer/database?store=upstream&table=cloud_snapshots&limit=1');
    assert.equal(upstream.status, 200); assert.ok(!JSON.stringify(upstream.body).includes('must-hide'));
    assert.equal((await request('/api/developer/database?store=platform&table=device_key_secrets')).status, 400);
    assert.equal((await request('/api/sync?job_id=b', tokens.a)).status, 404);
    assert.equal((await request('/api/sync?job_id=a', tokens.a)).body.job.id, 'a');
    assert.equal((await request('/api/developer/guide')).status, 200);
    assert.equal((await request('/api/developer/guide', tokens.a)).status, 403);
    const apps = await request('/api/apps'); assert.equal(apps.status, 200); assert.equal(apps.body.items.length, 2);
    assert.equal(apps.body.source_scope.default_app_code, null); assert.equal(apps.body.source_scope.source, 'historical_snapshot');
    assert.equal(apps.body.source_scope.local_drafts, false);
    const licenses = await request('/api/licenses'); assert.equal(licenses.status, 200); assert.equal(licenses.body.items.length, 2);
    const benchmark = await request('/api/benchmark'); assert.equal(benchmark.status, 200); assert.equal(benchmark.body.users, 12);
    assert.equal(benchmark.body.source_scope.source, 'SIMULATED');
    const voices = await request('/api/voices?limit=2'), nextVoices = await request('/api/voices?limit=2&offset=2');
    assert.equal(voices.status, 200); assert.equal(voices.body.total, 9); assert.equal(voices.body.has_more, true);
    assert.equal(voices.body.source_scope.source, 'SIMULATED'); assert.equal(voices.body.cloning_enabled, false);
    assert.notEqual(voices.body.voices[0].code, nextVoices.body.voices[0].code);
    const privateVoices = await request('/api/voices', tokens.a);
    assert.ok(privateVoices.body.voices.every((row: any) => row.shared || row.creator_id === 'a'));
    const filteredVoices = await request('/api/voices?q=sim-1&limit=2'); assert.equal(filteredVoices.body.total, 1);
    const bindings = await request('/api/voices/bindings?limit=2'), nextBindings = await request('/api/voices/bindings?limit=2&offset=2');
    assert.equal(bindings.status, 200); assert.equal(bindings.body.total, 8); assert.notEqual(bindings.body.items[0].id, nextBindings.body.items[0].id);
    assert.equal((await request('/api/voices/bindings?q=sim-binding-1&status=pending_reconcile&limit=2')).body.total, 1);
    assert.equal((await request('/api/voices/bindings', tokens.a)).status, 403);
    assert.equal((await request('/api/voices?limit=0')).status, 400);
    assert.equal((await request('/api/access', 'invalid')).status, 401);
    assert.equal((await pool.query("SELECT to_regclass('platform.voice_previews') AS name")).rows[0].name, null);
    await pool.query("INSERT INTO platform.accounts VALUES('no-plan','管理身份但未配置权益','dealer','root',0)");
    const missingPlan = await request('/api/access');
    assert.equal(missingPlan.status, 200);
    assert.equal(missingPlan.body.accounts.length, 3);
    assert.equal(missingPlan.body.accounts.find((row: any) => row.id === 'no-plan').plan, null);
});
