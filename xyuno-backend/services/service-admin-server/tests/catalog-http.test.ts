import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { createManagementServer } from '../src/runtime/server.js';
import type { SnapshotDatabase } from '../src/data/snapshot-repository.js';
interface TestDatabase extends SnapshotDatabase {
    exec(sql: string): void;
    close(): void;
    query(sql: string): {
        get(...bindings: string[]): unknown;
        run(...bindings: string[]): unknown;
    };
}
const { Database } = createRequire(import.meta.url)('bun:sqlite') as {
    Database: new (path: string) => TestDatabase;
};
test('Bun HTTP licenses/apps/app preserve authorization, query parsing, draft numbers and corrupt snapshot errors', async (t) => {
    const temporary = temporaryPostgres(), pool = new pg.Pool(temporary.config), directory = mkdtempSync(join(tmpdir(), 'xyuno-catalog-http-')), sqlitePath = join(directory, 'audit.sqlite3'), sqlite = new Database(sqlitePath);
    const rootToken = 'catalog-root-fixture', dealerToken = 'mk-' + 'd'.repeat(40);
    const app = createManagementServer({ postgres: temporary.config, rootToken, secrets: ['license-secret-fixture'], bootstrap: { settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 2 }, catalog: { sqlitePath, namespace: 'fixture', configuredSns: ['sn-a', 'sn-b'], defaultAppCode: 'parent' } });
    t.after(async () => { await app.close(); sqlite.close(); await pool.end(); temporary.close(); rmSync(directory, { recursive: true, force: true }); });
    await pool.query(`CREATE SCHEMA platform; CREATE TABLE platform.accounts(id text,name text,role text,disabled bigint); CREATE TABLE platform.access_keys(account_id text,digest text,revoked bigint,expires_at bigint); CREATE TABLE platform.app_owners(sn text,code text,creator_id text,config text); CREATE TABLE platform.app_drafts(namespace text,sn text,code text,revision bigint,fields text,state text,message text);`);
    await pool.query('INSERT INTO platform.accounts VALUES($1,$2,$3,0)', ['dealer', '代理商', 'dealer']);
    await pool.query('INSERT INTO platform.access_keys VALUES($1,$2,0,$3)', ['dealer', createHash('sha256').update(dealerToken).digest('hex'), Math.floor(Date.now() / 1000) + 3600]);
    await pool.query(`INSERT INTO platform.app_owners VALUES('sn-a','app_u_owned','dealer','{}'); INSERT INTO platform.app_drafts VALUES('fixture','sn-a','app_u_owned',9007199254740993,'{"name":"草稿","token":"not public"}','pending','待同步');`);
    sqlite.exec('CREATE TABLE cloud_snapshots(namespace TEXT,kind TEXT,identity TEXT,data TEXT,checked_at TEXT)');
    const put = (kind: string, id: string, data: unknown) => sqlite.query('INSERT INTO cloud_snapshots VALUES(?,?,?,?,?)').run('fixture', kind, id, JSON.stringify(data), '2026-01-01');
    put('license', 'sn-a', { sn: 'sn-a', license: 'license-secret-fixture', description: 'license-secret-fixture' });
    put('app', 'sn-a:app_u_owned', { ai_app_code: 'app_u_owned', name: '云端' });
    put('catalog', 'all', { items: [], complete: true, queried_sn_count: 2 });
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const address = app.server.address();
    assert(address && typeof address === 'object');
    const call = async (path: string, token = dealerToken) => { const response = await fetch('http://127.0.0.1:' + address.port + path, { headers: { Authorization: 'Bearer ' + token } }); const text = await response.text(); return { status: response.status, text, body: JSON.parse(text) as Record<string, any> }; };
    const licenses = await call('/api/licenses');
    assert.equal(licenses.status, 200);
    assert.deepEqual(licenses.body.items, [{ sn: 'sn-a', description: '[已隐藏]', checked_at: '2026-01-01' }]);
    const own = await call('/api/app?sn=&sn=sn-a&sn=sn-b&code=app_u_owned');
    assert.equal(own.status, 200);
    assert.equal(own.body.data.name, '草稿');
    assert.equal(own.body.data.token, undefined);
    assert.match(own.text, /"revision"\s*:\s*9007199254740993\b/);
    assert.equal((await call('/api/app?sn=sn-b&code=app_u_owned')).status, 404);
    assert.equal((await call('/api/app?sn=sn-a&code=missing', rootToken)).status, 404);
    const listing = await call('/api/apps?sn=sn-b');
    assert.equal(listing.status, 200);
    assert.equal(listing.body.items[0].ai_app_code, 'app_u_owned');
    assert.match(listing.text, /"draft_revision"\s*:\s*9007199254740993\b/);
    assert.equal((await call('/api/licenses', 'invalid')).status, 401);
    assert.equal((await call('/api/apps?sn=missing')).status, 404);
    // Missing items is only dereferenced for superadmin; the dealer branch ignores it.
    sqlite.query("UPDATE cloud_snapshots SET data=? WHERE kind='catalog'").run('{"complete":true}');
    assert.equal((await call('/api/apps')).status, 200);
    assert.equal((await call('/api/apps', rootToken)).status, 400);
    sqlite.query("UPDATE cloud_snapshots SET data=? WHERE kind='catalog'").run('{"items":[{"ai_app_code":"x","accessible_sns":null}],"complete":true,"queried_sn_count":2}');
    assert.equal((await call('/api/apps', rootToken)).status, 400);
    sqlite.query("UPDATE cloud_snapshots SET data=? WHERE kind='app'").run('null');
    assert.equal((await call('/api/app?sn=sn-a&code=app_u_owned')).status, 400);
});
