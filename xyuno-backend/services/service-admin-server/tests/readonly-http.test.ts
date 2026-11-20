import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { createManagementServer } from '../src/runtime/server.js';
import { temporaryPostgres } from './helpers/postgres.js';
test('Bun readonly HTTP routes retain permissions, Python query semantics and concurrent isolation', async (t) => {
    const database = temporaryPostgres(), pool = new pg.Pool(database.config);
    const directory = mkdtempSync(join(tmpdir(), 'xyuno-inspection-http-'));
    const report = join(directory, 'summary.json');
    writeFileSync(report, JSON.stringify({ users: 17 }));
    const dealer = 'mk-' + 'd'.repeat(40), other = 'mk-' + 'o'.repeat(40), root = 'root-http-test';
    const common = { postgres: database.config, rootToken: root, secrets: [], bootstrap: { settings: {}, voices: [], clientUrl: '', promptVariable: '', configuredSnCount: 0 }, nowSeconds: () => 1000 };
    const enabled = createManagementServer({ ...common, inspection: { benchmarkReportPath: report } });
    const disabled = createManagementServer(common);
    t.after(async () => { await enabled.close(); await disabled.close(); await pool.end(); database.close(); rmSync(directory, { recursive: true, force: true }); });
    await pool.query(`CREATE SCHEMA platform;
    CREATE TABLE platform.accounts(id text primary key,name text,role text,disabled bigint);
    CREATE TABLE platform.access_keys(id text primary key,account_id text,digest text,revoked bigint,expires_at bigint);
    CREATE TABLE platform.sync_jobs(id text primary key,actor_id text,target text,state text,message text,created_at text,finished_at text);`);
    for (const [id, key] of [['dealer', dealer], ['other', other]]) {
        await pool.query('INSERT INTO platform.accounts VALUES($1,$1,$2,0)', [id, 'dealer']);
        await pool.query('INSERT INTO platform.access_keys VALUES($1,$1,$2,0,2000)', [id, createHash('sha256').update(key!).digest('hex')]);
    }
    await pool.query(`INSERT INTO platform.sync_jobs VALUES
    ('a','dealer','{"action":"pull"}','running','a','2030',NULL),
    ('b','dealer','{"action":"push"}','uncertain','b','2020',NULL),
    ('z','other','{"action":"provision"}','completed','z','2010','2011')`);
    const listen = async (app: typeof enabled) => { await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve)); const address = app.server.address(); assert(address && typeof address === 'object'); return 'http://127.0.0.1:' + address.port; };
    const base = await listen(enabled), disabledBase = await listen(disabled);
    const request = async (token: string, path: string, origin = base) => {
        const response = await fetch(origin + path, { headers: { Authorization: 'Bearer ' + token } });
        return { status: response.status, body: await response.json() as {
                job?: {
                    id: string;
                    actor_id: string;
                    target: string;
                };
                available?: boolean;
                users?: number;
                error?: {
                    message: string;
                };
            } };
    };
    const benchmark = await request(root, '/api/benchmark');
    assert.equal(benchmark.status, 200);
    assert.equal(benchmark.body.available, true);
    assert.equal(benchmark.body.users, 17);
    const denial = await request(dealer, '/api/benchmark');
    assert.equal(denial.status, 403);
    assert.equal(denial.body.error?.message, '只有超级管理员可查看全局压测记录。');
    assert.equal((await request(dealer, '/api/sync?job_id=z')).status, 404);
    assert.equal((await request(root, '/api/sync?job_id=missing')).status, 404);
    assert.equal((await request(dealer, '/api/sync?job_id=')).body.job?.id, 'b');
    assert.equal((await request(dealer, '/api/sync?job_id=a&job_id=z')).body.job?.id, 'a');
    assert.equal((await request(dealer, '/api/sync?job_id=&job_id=a')).body.job?.id, 'a');
    assert.equal((await request(root, '/api/sync?job_id=z')).body.job?.target, '{"action":"provision"}');
    for (const path of ['/api/sync', '/api/benchmark'])
        assert.equal((await request(root, path, disabledBase)).status, 503);
    // The old service admits 24 sockets; exercise 48 requests in bounded waves.
    for (let wave = 0; wave < 4; wave++) {
        const replies = await Promise.all(Array.from({ length: 12 }, (_, offset) => {
            const index = wave * 12 + offset;
            const token = [root, dealer, other][index % 3]!;
            return request(token, '/api/sync').then(result => ({ index, ...result }));
        }));
        for (const reply of replies) {
            assert.equal(reply.status, 200);
            assert.equal(reply.body.job?.id, reply.index % 3 === 1 ? 'b' : 'z');
            if (reply.index % 3 === 1)
                assert.equal(reply.body.job?.actor_id, 'dealer');
        }
    }
    await pool.query("UPDATE platform.access_keys SET revoked=1 WHERE account_id='dealer'");
    const revoked = await Promise.all(Array.from({ length: 12 }, () => request(dealer, '/api/sync')));
    for (const reply of revoked)
        assert.equal(reply.status, 401);
    assert.equal((await request(other, '/api/sync')).status, 200);
    writeFileSync(report, 'invalid');
    assert.equal((await request(root, '/api/benchmark')).status, 400);
    writeFileSync(report, 'null');
    assert.equal((await request(root, '/api/benchmark')).status, 500);
    rmSync(report);
    assert.deepEqual((await request(root, '/api/benchmark')).body, { available: false });
});
