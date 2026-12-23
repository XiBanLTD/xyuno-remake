import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PROJECTOR_VERSION, ROLLUP_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import {runAuditDashboardMaintenance} from '../../src/runtime/audit-dashboard-maintenance.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
// capacity-remediation 19.5: the offline backfill command. Version checks that write nothing, SIGINT/SIGTERM with exit code 130 and a rerun
// that continues from the committed cursor, the progress and final log lines, and the status output.
const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const application = 'audit-dashboard-maintenance';
type Line = Record<string, unknown>;
async function withDatabase(body: (db: Database, url: string) => Promise<void>) {
  const fixture = await localCaseDatabase();
  const db = new Database(fixture.config);
  try {
    await migrateCaseSchema(db);
    await body(db, `postgresql://127.0.0.1:${fixture.config.port}/${fixture.config.database}`);
  } finally {
    await db.close();
    await fixture.close();
  }
}
/**
 * Records of a database that has never been backfilled: no index rows, empty queue, state at version 0. They lie three to five hours back,
 * so their hours have ended and the Rollup_Builder can build them.
 */
async function insertRecords(db: Database, count: number) {
  await db.query(
    `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,tenant_id,account_id)
     SELECT 'bulk-'||lpad(g::text,6,'0'),'bulk-'||lpad(g::text,6,'0'),'query_security_check_pro',
            now()-interval '3 hours'-g*interval '1 second','{}','tenant-a','account-'||(g%7)
     FROM generate_series(1,$1) g`, [count]);
  await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
}
const hoursOfRecords = async (db: Database) => Number((await db.query<{n: string}>(
  `SELECT count(DISTINCT date_trunc('hour',request_time,'UTC')) n FROM business_archive.security_audit_records`)).rows[0].n);
const count = async (db: Database, table: string) => Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.${table}`)).rows[0].n);
/** Everything the command could write: the state row and the row counts of the projection and pre-aggregation tables. */
async function writes(db: Database) {
  return JSON.stringify({
    state: (await db.query('SELECT * FROM business_archive.security_audit_dashboard_state')).rows,
    queue: (await db.query('SELECT record_id FROM business_archive.security_audit_dashboard_queue ORDER BY record_id')).rows.length,
    index: await count(db, 'security_audit_dashboard_index'), hours: await count(db, 'security_audit_dashboard_rollup_hours'),
    rollup: await count(db, 'security_audit_dashboard_rollup'), users: await count(db, 'security_audit_dashboard_rollup_users'),
    dirty: await count(db, 'security_audit_dashboard_rollup_dirty'),
  });
}
const collect = () => {
  const lines: Line[] = [];
  return {lines, log: (line: Line) => { lines.push(line); }};
};
interface Command {
  lines: Line[];
  stderr: () => string;
  signal(name: NodeJS.Signals): void;
  exit: Promise<number | null>;
}
/** The command as an operator runs it: a separate process with BUSINESS_ADMIN_DATABASE_URL. */
function command(url: string, subcommand: string): Command {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/runtime/audit-dashboard-maintenance.ts', subcommand], {
    cwd: packageRoot, env: {...process.env, BUSINESS_ADMIN_DATABASE_URL: url}, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines: Line[] = [];
  let pending = '', stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    pending += chunk.toString();
    for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
      lines.push(JSON.parse(pending.slice(0, end)));
      pending = pending.slice(end + 1);
    }
  });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const exit = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  return {lines, stderr: () => stderr, signal: name => { child.kill(name); }, exit};
}
async function waitFor(condition: () => Promise<boolean>, what: string, milliseconds = 30000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(50);
  }
  throw new Error('Timed out waiting for ' + what);
}
const eventOf = (lines: Line[], event: string) => {
  const found = lines.filter(line => line.event === event);
  assert.equal(found.length, 1, `exactly one ${event} line in ${JSON.stringify(lines)}`);
  return found[0];
};
const statusKeys = [
  'event', 'code_projector_version', 'code_rollup_version', 'projector_version', 'backfill_target', 'cursor_time', 'cursor_id', 'covered_from',
  'queue_length', 'rollup_hours_dirty', 'rollup_hours_stale', 'rollup_hours_built',
].sort();
const isoUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

test('a migration version or checksum mismatch stops the command and writes nothing', {timeout: 120000}, async () => {
  await withDatabase(async (db, url) => {
    await insertRecords(db, 20);
    const before = await writes(db);
    const rows = (await db.query<{version: number; checksum: string; applied_at: Date}>('SELECT * FROM business_archive.migrations ORDER BY version')).rows;
    const last = rows[rows.length - 1];
    await db.query('DELETE FROM business_archive.migrations WHERE version=$1', [last.version]);
    for (const subcommand of ['backfill', 'status'] as const) {
      const {lines, log} = collect();
      await assert.rejects(runAuditDashboardMaintenance(url, subcommand, {log}), /schema version or checksum mismatch/);
      assert.deepEqual(lines, []);
    }
    const child = command(url, 'backfill');
    assert.equal(await child.exit, 1);
    assert.deepEqual(child.lines, []);
    assert.match(child.stderr(), /"event":"audit_dashboard_maintenance_failed".*"command":"backfill".*checksum mismatch/);
    assert.equal(await writes(db), before);
    await db.query('INSERT INTO business_archive.migrations(version,checksum,applied_at) VALUES($1,$2,$3)', [last.version, last.checksum, last.applied_at]);
    await db.query('UPDATE business_archive.migrations SET checksum=$1 WHERE version=1', ['0'.repeat(64)]);
    await assert.rejects(runAuditDashboardMaintenance(url, 'backfill', collect()), /schema version or checksum mismatch/);
    assert.equal(await writes(db), before);
  });
});
test('a stored projector version or backfill target newer than the code stops the command and writes nothing', {timeout: 120000}, async () => {
  await withDatabase(async (db, url) => {
    await insertRecords(db, 20);
    for (const column of ['projector_version', 'backfill_target']) {
      await db.query(`UPDATE business_archive.security_audit_dashboard_state SET ${column}=$1`, [PROJECTOR_VERSION + 1]);
      const before = await writes(db);
      const {lines, log} = collect();
      await assert.rejects(runAuditDashboardMaintenance(url, 'backfill', {log}), /newer than this code/);
      assert.deepEqual(lines, []);
      assert.equal(await writes(db), before, column);
      // status only reads, and shows the newer state.
      const status = collect();
      assert.equal(await runAuditDashboardMaintenance(url, 'status', status), 0);
      assert.equal(status.lines[0][column], PROJECTOR_VERSION + 1);
      assert.equal(await writes(db), before);
      await db.query('UPDATE business_archive.security_audit_dashboard_state SET projector_version=0,backfill_target=0');
    }
    await db.query('UPDATE business_archive.security_audit_dashboard_state SET backfill_target=$1', [PROJECTOR_VERSION + 1]);
    const child = command(url, 'backfill');
    assert.equal(await child.exit, 1);
    assert.match(child.stderr(), /"event":"audit_dashboard_maintenance_failed".*newer than this code/);
    assert.deepEqual(child.lines, []);
  });
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  test(`${signal} ends the command after the running transaction with exit code 130, and a rerun continues from the cursor`, {timeout: 180000}, async () => {
    await withDatabase(async (db, url) => {
      const total = 7000;
      await insertRecords(db, total);
      const hours = await hoursOfRecords(db);
      const status = command(url, 'status');
      assert.equal(await status.exit, 0);
      const fresh = eventOf(status.lines, 'audit_dashboard_status');
      assert.deepEqual(Object.keys(fresh).sort(), statusKeys);
      assert.deepEqual(fresh, {
        event: 'audit_dashboard_status', code_projector_version: PROJECTOR_VERSION, code_rollup_version: ROLLUP_VERSION,
        projector_version: 0, backfill_target: 0, cursor_time: null, cursor_id: null, covered_from: null,
        queue_length: 0, rollup_hours_dirty: 0, rollup_hours_stale: 0, rollup_hours_built: 0,
      });
      // An open transaction holds the state row, so the first backfill page of the command waits inside its transaction.
      const holder = await db.pool.connect();
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM business_archive.security_audit_dashboard_state FOR UPDATE');
      const first = command(url, 'backfill');
      try {
        await waitFor(async () => Number((await db.query<{n: string}>(
          `SELECT count(*) n FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'`, [application])).rows[0].n) > 0, 'the page transaction to wait');
        first.signal(signal);
        await delay(300);
        assert.equal((await db.query('SELECT 1 FROM business_archive.security_audit_dashboard_queue LIMIT 1')).rowCount, 0, 'nothing is committed while the signal waits');
      } finally {
        await holder.query('COMMIT');
        holder.release();
      }
      // The transaction in flight finishes (one full page queued, cursor and covered_from saved), then the command stops.
      assert.equal(await first.exit, 130);
      assert.deepEqual(first.lines.map(line => line.event), ['audit_dashboard_backfill_interrupted']);
      const interrupted = first.lines[0];
      assert.deepEqual(Object.keys(interrupted).sort(), [
        'backfill_target', 'covered_from', 'cursor_id', 'cursor_time', 'enqueued', 'event', 'projected', 'projector_version', 'scanned', 'signal',
      ]);
      assert.equal(interrupted.signal, signal);
      assert.deepEqual({scanned: interrupted.scanned, enqueued: interrupted.enqueued, projected: interrupted.projected}, {scanned: 5000, enqueued: 5000, projected: 0});
      assert.deepEqual({projector_version: interrupted.projector_version, backfill_target: interrupted.backfill_target}, {projector_version: 0, backfill_target: PROJECTOR_VERSION});
      assert.match(String(interrupted.cursor_time), isoUtc);
      assert.equal(interrupted.covered_from, interrupted.cursor_time);
      assert.match(String(interrupted.cursor_id), /^bulk-\d{6}$/);
      assert.equal(await count(db, 'security_audit_dashboard_queue'), 5000);
      assert.equal(await count(db, 'security_audit_dashboard_index'), 0);
      const midway = command(url, 'status');
      assert.equal(await midway.exit, 0);
      assert.deepEqual(midway.lines[0], {
        ...fresh, backfill_target: PROJECTOR_VERSION, cursor_time: interrupted.cursor_time, cursor_id: interrupted.cursor_id,
        covered_from: interrupted.covered_from, queue_length: 5000,
      });
      // Rerun: the queued page is projected first, then the scan continues after the cursor and reads only the remaining records.
      const second = command(url, 'backfill');
      assert.equal(await second.exit, 0, second.stderr());
      assert.deepEqual(second.lines.map(line => line.event), ['audit_dashboard_backfill_done']);
      const done = second.lines[0];
      assert.deepEqual(Object.keys(done).sort(), ['duration_ms', 'enqueued', 'event', 'projected', 'rollup_hours', 'scanned']);
      assert.deepEqual({scanned: done.scanned, enqueued: done.enqueued, projected: done.projected, rollup_hours: done.rollup_hours},
        {scanned: total - 5000, enqueued: total - 5000, projected: total, rollup_hours: hours});
      assert.equal(typeof done.duration_ms, 'number');
      assert.equal(await count(db, 'security_audit_dashboard_index'), total);
      assert.equal(await count(db, 'security_audit_dashboard_queue'), 0);
      assert.equal(await count(db, 'security_audit_dashboard_rollup_hours'), hours);
      const finished = command(url, 'status');
      assert.equal(await finished.exit, 0);
      assert.deepEqual(finished.lines[0], {
        ...fresh, projector_version: PROJECTOR_VERSION, backfill_target: PROJECTOR_VERSION, rollup_hours_built: hours,
      });
      // Nothing is left: a third run only confirms.
      const third = command(url, 'backfill');
      assert.equal(await third.exit, 0, third.stderr());
      assert.deepEqual({scanned: third.lines[0].scanned, enqueued: third.lines[0].enqueued, projected: third.lines[0].projected, rollup_hours: third.lines[0].rollup_hours},
        {scanned: 0, enqueued: 0, projected: 0, rollup_hours: 0});
    });
  });
}
test('a progress line every 50,000 projected records and a final line with the totals', {timeout: 120000}, async () => {
  await withDatabase(async (db, url) => {
    await insertRecords(db, 130);
    const hours = await hoursOfRecords(db);
    const {lines, log} = collect();
    // 50,000 scaled down to 50 so a small data set crosses it; the page and batch sizes are small as well.
    assert.equal(await runAuditDashboardMaintenance(url, 'backfill', {log, chunk: 40, batchSize: 25, progressEvery: 50}), 0);
    const progress = lines.filter(line => line.event === 'audit_dashboard_backfill_progress');
    assert.equal(progress.length, 2);
    progress.forEach((line, index) => {
      assert.deepEqual(Object.keys(line).sort(), ['covered_from', 'enqueued', 'event', 'projected', 'rate_per_s', 'scanned']);
      const projected = line.projected as number;
      assert.ok(projected >= 50 * (index + 1) && projected < 50 * (index + 1) + 25, `line ${index}: ${projected}`);
      assert.match(String(line.covered_from), isoUtc);
      assert.ok(Number.isInteger(line.rate_per_s) && (line.rate_per_s as number) > 0);
      assert.ok((line.scanned as number) >= projected && (line.enqueued as number) >= projected);
    });
    assert.equal(lines.length, 3);
    assert.equal(lines[2].event, 'audit_dashboard_backfill_done');
    const done = lines[2];
    assert.deepEqual(Object.keys(done).sort(), ['duration_ms', 'enqueued', 'event', 'projected', 'rollup_hours', 'scanned']);
    assert.deepEqual({scanned: done.scanned, enqueued: done.enqueued, projected: done.projected, rollup_hours: done.rollup_hours}, {scanned: 130, enqueued: 130, projected: 130, rollup_hours: hours});
    assert.ok(Number.isInteger(done.duration_ms) && (done.duration_ms as number) >= 0);
  });
});
test('status prints one line with the state, the queue and the hourly pre-aggregation, and writes nothing', {timeout: 120000}, async () => {
  await withDatabase(async (db, url) => {
    await insertRecords(db, 130);
    const first = collect();
    assert.equal(await runAuditDashboardMaintenance(url, 'backfill', {log: first.log, chunk: 40, batchSize: 25}), 0);
    const hours = await hoursOfRecords(db);
    // A new audit record: queued by the trigger, and (once projected) its hour is in the change log.
    await db.query(
      `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,tenant_id,account_id)
       VALUES('late-1','late-1','query_security_check_pro',now()-interval '4 hours','{}','tenant-a','account-a')`);
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET rollup_version=rollup_version+1 WHERE hour=(SELECT min(hour) FROM business_archive.security_audit_dashboard_rollup_hours)`);
    const before = await writes(db);
    const status = collect();
    assert.equal(await runAuditDashboardMaintenance(url, 'status', status), 0);
    assert.equal(await writes(db), before);
    assert.equal(status.lines.length, 1);
    assert.deepEqual(status.lines[0], {
      event: 'audit_dashboard_status', code_projector_version: PROJECTOR_VERSION, code_rollup_version: ROLLUP_VERSION,
      projector_version: PROJECTOR_VERSION, backfill_target: PROJECTOR_VERSION, cursor_time: null, cursor_id: null, covered_from: null,
      queue_length: 1, rollup_hours_dirty: 0, rollup_hours_stale: 1, rollup_hours_built: hours,
    });
  });
});
