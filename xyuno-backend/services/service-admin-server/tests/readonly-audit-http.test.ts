import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { createManagementServer } from '../src/runtime/server.js';
import { createReadonlyAudit } from '../src/runtime/readonly-audit.js';

const { Database } = createRequire(import.meta.url)('bun:sqlite');
test('standalone read-only audit HTTP preserves merged pages, filters, totals and tenant isolation without starting control tasks', async t => {
    const temp = temporaryPostgres(), pool = new pg.Pool(temp.config);
    const directory = mkdtempSync(join(tmpdir(), 'xyuno-readonly-audit-'));
    const filename = join(directory, 'audit.sqlite3');
    const sqlite = new Database(filename);
    sqlite.exec('CREATE TABLE operations(id TEXT PRIMARY KEY,action TEXT,app_code TEXT,sn TEXT,status TEXT,created_at TEXT,result TEXT,actor_id TEXT)');
    const expected: { id: string; actor_id: string; target: string; status: string }[] = [];
    await pool.query(`CREATE SCHEMA platform;
        CREATE TABLE platform.accounts(id TEXT PRIMARY KEY,name TEXT,role TEXT,disabled bigint);
        CREATE TABLE platform.access_keys(id TEXT PRIMARY KEY,account_id TEXT,digest TEXT,revoked bigint,expires_at bigint);
        CREATE TABLE platform.audit_events(id bigint,actor_id TEXT,action TEXT,target TEXT,created_at TEXT);
        CREATE FUNCTION platform.readonly_action(value TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
        BEGIN IF current_setting('transaction_read_only') <> 'on' THEN RAISE EXCEPTION 'audit connection must be read-only'; END IF; RETURN value; END $$;
        CREATE VIEW platform.access_audit AS SELECT id,actor_id,platform.readonly_action(action) AS action,target,created_at FROM platform.audit_events;
        CREATE TABLE platform.sync_jobs(id TEXT,actor_id TEXT,target TEXT,state TEXT,message TEXT,created_at TEXT);`);
    const tokens = { a: 'mk-' + 'a'.repeat(40), b: 'mk-' + 'b'.repeat(40), device: 'sk-' + 'd'.repeat(40) };
    for (const [id, token] of Object.entries(tokens)) {
        await pool.query('INSERT INTO platform.accounts VALUES($1,$1,$2,0)', [id, id === 'device' ? 'device' : 'dealer']);
        await pool.query('INSERT INTO platform.access_keys VALUES($1,$1,$2,0,9999999999)', [id, createHash('sha256').update(token).digest('hex')]);
    }
    for (let i = 1; i <= 18; i++) {
        const actor_id = i % 2 ? 'a' : 'b', target = i % 3 ? 'app-alpha' : 'app-beta';
        if (i <= 8) {
            await pool.query("INSERT INTO platform.audit_events VALUES($1,$2,'update',$3,'2026-11-18T00:00:00Z')", [i, actor_id, target]);
            expected.push({ id: 'access:' + i, actor_id, target, status: 'completed' });
        } else {
            const status = i % 4 ? 'completed' : 'uncertain';
            sqlite.query('INSERT INTO operations VALUES(?,?,?,?,?,?,?,?)').run('op-' + i, 'update', target, '', status, '2026-11-18T00:00:00Z', '{"message":"test"}', actor_id);
            expected.push({ id: 'operation:op-' + i, actor_id, target, status });
        }
    }
    sqlite.close();
    const before = readFileSync(filename);
    const common = { postgres: temp.config, rootToken: 'readonly-audit-root', secrets: [],
        bootstrap: { settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 0 } };
    const auditConfig = { platformSources: ['access_audit', 'sync_jobs'] as ('access_audit' | 'sync_jobs')[], sqlitePath: filename };
    const enabled = createManagementServer({ ...common, readonlyAudit: auditConfig });
    t.after(async () => { await enabled.close(); await pool.end(); temp.close(); rmSync(directory, { recursive: true, force: true }); });
    await enabled.ready;
    await new Promise<void>(resolve => enabled.server.listen(0, '127.0.0.1', resolve));
    const address = enabled.server.address(); assert(address && typeof address === 'object');
    const base = 'http://127.0.0.1:' + address.port;
    const request = async (token: string | undefined, query: URLSearchParams, method = 'GET') => {
        const response = await fetch(base + '/api/audit?' + query, { method, headers: token ? { Authorization: 'Bearer ' + token } : {} });
        return { status: response.status, body: await response.json() as any };
    };
    const params = () => new URLSearchParams({ from: '2026-11-18', to: '2026-11-18', limit: '3' });
    for (const [token, owner] of [[common.rootToken, undefined], [tokens.a, 'a'], [tokens.b, 'b']] as const) {
        const query = params(), visible = expected.filter(row => !owner || row.actor_id === owner), ids: string[] = [];
        do {
            const response = await request(token, query);
            assert.equal(response.status, 200);
            assert.equal(response.body.total, visible.length);
            assert.deepEqual(response.body.source_scope, { platform_sources: ['access_audit', 'sync_jobs'], excluded_platform_sources: ['voice_registrations', 'voice_deletions', 'voice_previews'], upstream_operations: true });
            assert.ok(response.body.items.every((row: any) => !owner || row.actor_id === owner));
            ids.push(...response.body.items.map((row: any) => row.id));
            if (!response.body.has_more) break;
            query.set('cursor', response.body.next_cursor);
        } while (ids.length <= visible.length);
        assert.deepEqual(ids.toSorted(), visible.map(row => row.id).toSorted());
        assert.equal(new Set(ids).size, visible.length);
        const filter = params(); filter.set('target', 'app-alpha'); filter.set('status', 'completed'); filter.set('q', 'update');
        const filtered = await request(token, filter);
        assert.equal(filtered.status, 200);
        assert.equal(filtered.body.total, visible.filter(row => row.target === 'app-alpha' && row.status === 'completed').length);
        assert.ok(filtered.body.items.every((row: any) => row.target === 'app-alpha' && row.status === 'completed'));
    }
    const attemptedEscape = params(); attemptedEscape.set('actor_id', 'b');
    assert.equal((await request(tokens.a, attemptedEscape)).body.total, expected.filter(row => row.actor_id === 'a').length);
    for (const token of [undefined, 'invalid', tokens.device]) assert.equal((await request(token, params())).status, 401);
    await pool.query("UPDATE platform.access_keys SET revoked=1 WHERE account_id='a'");
    assert.equal((await request(tokens.a, params())).status, 401);
    assert.equal((await request(common.rootToken, params(), 'POST')).status, 404);
    assert.equal((await pool.query('SELECT count(*) FROM platform.audit_events')).rows[0].count, '8');
    assert.deepEqual(readFileSync(filename), before);
    assert.equal((await pool.query("SELECT to_regclass('platform.voice_previews') AS name")).rows[0].name, null);

    // A SELECT invoking a mutating database function must still be rejected by
    // the actual read-only audit connection, with the original rows untouched.
    await pool.query(`CREATE OR REPLACE FUNCTION platform.readonly_action(value TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO platform.audit_events VALUES(999,'a','unexpected-write','app-alpha','2026-11-18T00:00:00Z'); RETURN value; END $$;`);
    assert.equal((await request(common.rootToken, params())).status, 500);
    assert.equal((await pool.query('SELECT count(*) FROM platform.audit_events')).rows[0].count, '8');

    // An explicitly selected absent source fails readiness; it is never created.
    const missing = createReadonlyAudit(temp.config, { platformSources: ['voice_previews'] });
    await assert.rejects(missing.ready);
    await missing.close();
});
