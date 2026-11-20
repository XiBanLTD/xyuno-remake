import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { InspectionService } from '../src/business/inspection.js';
import { ManagementFailure } from '../src/business/errors.js';
import { FileBenchmarkReportRepository } from '../src/infrastructure/benchmark-report.js';
import { PgSyncRepository } from '../src/data/sync-repository.js';
import { temporaryPostgres } from './helpers/postgres.js';
import type { Principal } from '../src/ports/bootstrap.js';
const root: Principal = { id: 'root', name: 'root', role: 'superadmin' };
const dealer: Principal = { id: 'dealer', name: 'dealer', role: 'dealer' };
const hasKind = (kind: string) => (error: unknown) => error instanceof ManagementFailure && error.kind === kind;
test('benchmark reads a fixed fixture, preserves selected null fields and denies dealer before IO', async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'xyuno-report-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const filename = join(directory, 'summary.json');
    const service = new InspectionService({ latest: async () => undefined }, new FileBenchmarkReportRepository(filename));
    assert.deepEqual(await service.readBenchmark(root), { available: false });
    writeFileSync(filename, JSON.stringify({ users: 12, successful: 0, unknown: 'not public' }));
    const actual = await service.readBenchmark(root);
    assert.deepEqual(actual, { available: true, started_at: null, users: 12, requests: null, successful: 0, elapsed_seconds: null,
        max_busy_slots: null, total_latency_seconds: null, ttft_seconds: null, second_turn_correct: null, second_turn_count: null, slot_task_counts: null });
    let reads = 0;
    const forbidden = new InspectionService({ latest: async () => undefined }, { read: async () => { reads++; throw Error('must not read'); } });
    await assert.rejects(forbidden.readBenchmark(dealer), hasKind('forbidden'));
    assert.equal(reads, 0);
    writeFileSync(filename, 'invalid json');
    await assert.rejects(service.readBenchmark(root), hasKind('invalid'));
    writeFileSync(filename, Buffer.from([0x22, 0xff, 0x22]));
    await assert.rejects(service.readBenchmark(root), hasKind('invalid'));
    writeFileSync(filename, '[]');
    await assert.rejects(service.readBenchmark(root), error => error instanceof Error && !(error instanceof ManagementFailure));
});
test('sync Drizzle PG read keeps id order, actor filtering, raw target and missing semantics', async (t) => {
    const database = temporaryPostgres();
    const pool = new pg.Pool(database.config);
    t.after(async () => { await pool.end(); database.close(); });
    await pool.query(`CREATE SCHEMA platform; CREATE TABLE platform.sync_jobs(
    id text PRIMARY KEY, actor_id text, target text, state text, message text, created_at text, finished_at text);`);
    const service = new InspectionService(new PgSyncRepository(pool), { read: async () => undefined });
    assert.deepEqual(await service.readSync(root), { job: null });
    await assert.rejects(service.readSync(dealer, 'absent'), hasKind('not_found'));
    await pool.query(`INSERT INTO platform.sync_jobs VALUES
    ('a','dealer','{"action":"push"}','running','newest time','2030',NULL),
    ('z','other','{"action":"pull"}','completed','largest id','2020','2021'),
    ('b','dealer','{"action":"provision"}','uncertain','dealer last id','2010',NULL)`);
    assert.equal((await service.readSync(root)).job?.id, 'z');
    assert.equal((await service.readSync(dealer)).job?.id, 'b');
    assert.equal((await service.readSync(dealer, '')).job?.id, 'b');
    await assert.rejects(service.readSync(dealer, 'z'), hasKind('not_found'));
    const known = await service.readSync(root, 'a');
    assert.equal(known.job?.target, '{"action":"push"}');
    assert.equal(known.job?.finished_at, null);
    assert.equal((await service.readSync(root, "' OR 1=1 --").catch(error => error)).kind, 'not_found');
});
