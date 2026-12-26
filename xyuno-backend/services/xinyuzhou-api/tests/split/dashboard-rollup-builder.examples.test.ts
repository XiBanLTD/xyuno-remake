import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import test, {type TestContext} from 'node:test';
import type {PoolClient} from 'pg';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgDashboardRollupStore} from '../../src/data/security-audit/dashboard-rollup-store.js';
import {planDashboardHours} from '../../src/data/security-audit/dashboard-rollup-summary.js';
import {DashboardRollup} from '../../src/business/security-audit/dashboard-rollup.js';
import type {DashboardRollupResult, DashboardRollupStore} from '../../src/business/ports/dashboard-rollup.js';
import type {AuditPeriod, AuditScope} from '../../src/business/ports/security-audit.js';
import {createBusinessAdmin} from '../../src/runtime/business-admin.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {insertAuditRecords, type AuditRecordRow} from './generators/audit-records.js';
import {dashboardTables, enqueueRecords, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {rollupTables, scenarioPeriod} from './helpers/dashboard-rollup-ops.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
// Task 21.8 (requirements 17.1, 17.9, 17.10): Rollup_Builder examples. Time budget and newest-first order, the two-minute rule, hours with
// queued records, and a failing rebuild: it is logged as dashboard_rollup, leaves the stored hour as it was and the summary equal to legacyDashboard().
const long = new Date('2027-06-01T00:00:00Z');
const day = (hour: number, minute = 0, second = 0) => new Date(Date.UTC(2026, 0, 5, hour, minute, second)).toISOString();
const record = (id: string, time: string, extra: Partial<AuditRecordRow> = {}): AuditRecordRow => ({
  id, detection_request_id: 'det-' + id, service_code: 'query_security_check_pro', bailian_request_id: null, data_id: null, provider_account_id: null,
  request_time: time, risk_level: 'R2', labels: 'ads', suggestion: null, content: 'x', scan_result: null,
  raw: {source: 'realtime_guardrail', direction: 'input', status: 'detected', modality: 'text'},
  account_id: 'acct-' + id, tenant_id: 'tenant-a', card_id: null, conversation_id: null, link_evidence: null, reconciled_to: null, ...extra,
});
/** One record in each of the hours 01:00 to 06:00 UTC of 2026-01-05, ids h1 to h6. */
const sixHours = () => [1, 2, 3, 4, 5, 6].map(hour => record('h' + hour, day(hour, 5 * hour)));
const iso = (hour: number) => day(hour).replace('.000Z', 'Z');
const tables = [...dashboardTables, ...rollupTables] as const;
async function load(db: Database, rows: AuditRecordRow[]) {
  await truncate(db, tables);
  await insertAuditRecords(db, rows);
  await markProjectorCurrent(db);
  await projectAll(db);
}
const text = (column: string) => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const builtHours = async (db: Database) => (await db.query<{h: string}>(
  `SELECT ${text('hour')} AS h FROM business_archive.security_audit_dashboard_rollup_hours ORDER BY hour DESC`)).rows.map(row => row.h);
const dirtyHours = async (db: Database) => (await db.query<{h: string}>(
  `SELECT DISTINCT ${text('hour')} AS h FROM business_archive.security_audit_dashboard_rollup_dirty ORDER BY h DESC`)).rows.map(row => row.h);
/** A store that remembers which hours its inner store built. */
function spy(inner: DashboardRollupStore) {
  const results: DashboardRollupResult[] = [];
  const store: DashboardRollupStore = {async buildNext(now) { const result = await inner.buildNext(now); results.push(result); return result; }};
  return {store, results};
}
test('a run builds from the newest hour to the oldest and starts no hour after the time budget', async () => {
  await withCaseDatabase(async db => {
    await load(db, sixHours());
    const {store, results} = spy(new PgDashboardRollupStore(db));
    let clock = 0;
    // Every reading of the monotonic clock is 400 ms after the previous one.
    const rollup = new DashboardRollup(store, {now: () => long, elapsed: () => (clock += 400) - 400});
    assert.deepEqual(await rollup.run(1000), {built: 3}, 'readings 0, 400, 800 are inside the budget, 1200 is not');
    assert.deepEqual(results.map(result => result.outcome === 'built' && result.hour), [iso(6), iso(5), iso(4)]);
    clock = 0;
    assert.deepEqual(await rollup.run(0), {built: 1}, 'at least one hour whatever the budget');
    assert.deepEqual(results.at(-1), {outcome: 'built', hour: iso(3)});
    assert.deepEqual(await builtHours(db), [iso(6), iso(5), iso(4), iso(3)]);
    clock = 0;
    assert.deepEqual(await rollup.run(Infinity), {built: 2});
    assert.deepEqual(await builtHours(db), [6, 5, 4, 3, 2, 1].map(iso), 'newest to oldest, each once');
    assert.deepEqual(await dirtyHours(db), []);
    assert.deepEqual(await rollup.run(1000), {built: 0}, 'nothing left');
    assert.equal(results.at(-1)?.outcome, 'none');
  });
});
test('an hour is built two minutes after it ended, not before', async () => {
  await withCaseDatabase(async db => {
    await load(db, sixHours().slice(0, 2));
    const end = Date.parse(iso(2)) + 3600000;
    const at = (offsetSeconds: number) => new DashboardRollup(new PgDashboardRollupStore(db), {now: () => new Date(end + offsetSeconds * 1000)});
    assert.deepEqual(await at(0).run(Infinity), {built: 1}, 'only hour 01 is old enough');
    assert.deepEqual(await builtHours(db), [iso(1)]);
    assert.deepEqual(await at(119).run(Infinity), {built: 0}, 'one second short');
    assert.deepEqual(await builtHours(db), [iso(1)]);
    assert.deepEqual(await dirtyHours(db), [iso(2)], 'its change log waits');
    assert.deepEqual(await at(120).run(Infinity), {built: 1});
    assert.deepEqual(await builtHours(db), [iso(2), iso(1)]);
    assert.deepEqual(await dirtyHours(db), []);
  });
});
test('an hour with a queued record is skipped, keeps its change log and is built after the queue is drained', async () => {
  await withCaseDatabase(async db => {
    await load(db, sixHours().slice(0, 3));
    await enqueueRecords(db, ['h3']);
    const store = new PgDashboardRollupStore(db);
    assert.deepEqual(await store.buildNext(long), {outcome: 'built', hour: iso(2)}, 'the newest hour holds the queued record, the next older one is built');
    assert.deepEqual(await store.buildNext(long), {outcome: 'built', hour: iso(1)});
    assert.deepEqual(await store.buildNext(long), {outcome: 'none'});
    assert.deepEqual(await dirtyHours(db), [iso(3)]);
    assert.deepEqual(await builtHours(db), [iso(2), iso(1)]);
    // The queue gets the record between the choice of the hour and its rebuild: the rebuild writes nothing and keeps the log.
    const skipped = await db.transaction(client => (store as unknown as {build(client: PoolClient, hour: string): Promise<DashboardRollupResult>}).build(client, iso(3)));
    assert.deepEqual(skipped, {outcome: 'skipped', hour: iso(3)});
    assert.deepEqual(await builtHours(db), [iso(2), iso(1)]);
    assert.deepEqual(await dirtyHours(db), [iso(3)]);
    assert.equal(Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup WHERE hour=$1::timestamptz`, [iso(3)])).rows[0].n), 0);
    await projectAll(db);
    assert.deepEqual(await store.buildNext(long), {outcome: 'built', hour: iso(3)});
    assert.deepEqual(await dirtyHours(db), []);
  });
});
const scope: AuditScope = {superadmin: true, include_risk_profile: true};
async function assertSummaryEqualsLegacy(db: Database, period: AuditPeriod, where: string, who: AuditScope = scope) {
  const audit = new PgAuditStore(db);
  for (const [dimension, kind] of [['all', 'all'], ['all', 'input'], ['contentModeration', 'all'], ['all', 'card']] as const) {
    const expected = await audit.legacyDashboard(who, period, dimension, kind);
    const {unprojected_count, ...actual} = await audit.dashboard(who, period, dimension, kind);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), `${where} ${dimension} ${kind}`);
    assert.deepStrictEqual(actual, expected, `${where} ${dimension} ${kind}`);
    assert.equal(typeof unprojected_count, 'number');
  }
}
// A period of five Beijing days whose hours leave two or more ranges in each of the plan's available, hourly and day lists: an hour without a record (never
// built, so live) in the second day, and in the fourth day two dirty hours with a single built hour between them. Each hour holds one record at a different
// offset (the first millisecond, the middle, the last millisecond of the hour), so records sit on both sides of every half-open bound.
test('a period with several ranges of available hours, hourly hours and whole days equals legacyDashboard field by field', async () => {
  await withCaseDatabase(async db => {
    const period = scenarioPeriod(0, 5), start = Date.parse(period.start_at);
    const at = (hour: number) => new Date(start + hour * 3600000).toISOString().replace('.000Z', 'Z');
    const offsets = [0, 1800000, 3599999];
    const emptyHour = 30, dirty = [80, 82];
    const rows = Array.from({length: 120}, (_, hour) => hour).filter(hour => hour !== emptyHour).map(hour => record('p' + hour,
      new Date(start + hour * 3600000 + offsets[hour % 3]).toISOString(), {
        account_id: 'acct-' + (hour % 7), tenant_id: hour % 5 === 0 ? 'tenant-b' : 'tenant-a', risk_level: ['R1', 'R2', 'R3', 'R4'][hour % 4], labels: ['ads', 'porn', 'ads,abuse'][hour % 3],
      }));
    await load(db, rows);
    const store = new PgDashboardRollupStore(db);
    while ((await store.buildNext(long)).outcome === 'built');
    await db.query('INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour) SELECT unnest($1::timestamptz[])', [dirty.map(at)]);
    const plan = await db.transaction(client => planDashboardHours(client, period), {readOnlySnapshot: true});
    assert.ok(plan.available.lo.length >= 2 && plan.hourly.lo.length >= 2 && plan.days.lo.length >= 2, 'every list has two or more ranges: ' + JSON.stringify(plan));
    const range = (list: [number, number][]) => ({lo: list.map(([lo]) => at(lo)), hi: list.map(([, hi]) => at(hi))});
    assert.deepStrictEqual(plan.available, range([[0, 30], [31, 80], [81, 82], [83, 120]]));
    assert.deepStrictEqual(plan.hourly, range([[24, 30], [31, 48], [72, 80], [81, 82], [83, 96]]), 'one of the hourly ranges is a single hour');
    assert.deepStrictEqual(plan.days, {lo: ['2026-01-01', '2026-01-03', '2026-01-05'], hi: ['2026-01-02', '2026-01-04', '2026-01-06']});
    await assertSummaryEqualsLegacy(db, period, 'several ranges');
    await assertSummaryEqualsLegacy(db, period, 'several ranges, tenant role', {superadmin: false, tenant_id: 'tenant-a', include_risk_profile: false});
  });
});
const hourDigest = async (db: Database, hour: string) => (await db.query<{digest: string; built_at: string}>(
  `SELECT (SELECT md5(coalesce(string_agg(row_to_json(x)::text,'|' ORDER BY row_to_json(x)::text),'')) FROM
            (SELECT * FROM business_archive.security_audit_dashboard_rollup WHERE hour=$1::timestamptz) x) AS digest,
          (SELECT built_at::text FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1::timestamptz) AS built_at`, [hour])).rows[0];
const failOnUsers = (db: Database) => db.query(
  `CREATE FUNCTION business_archive.rollup_injected_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected rollup failure'; END $$;
   CREATE TRIGGER rollup_injected_failure BEFORE INSERT ON business_archive.security_audit_dashboard_rollup_users
     FOR EACH ROW EXECUTE FUNCTION business_archive.rollup_injected_failure()`);
const stopFailing = (db: Database) => db.query(
  'DROP TRIGGER rollup_injected_failure ON business_archive.security_audit_dashboard_rollup_users; DROP FUNCTION business_archive.rollup_injected_failure()');
test('a rebuild that fails midway rolls back, keeps the stored hour and its change log, and the summary still equals legacyDashboard', async () => {
  await withCaseDatabase(async db => {
    const period = scenarioPeriod(0, 30);
    await load(db, sixHours());
    const store = new PgDashboardRollupStore(db);
    while ((await store.buildNext(long)).outcome === 'built');
    await assertSummaryEqualsLegacy(db, period, 'all hours built');
    const before = await hourDigest(db, iso(4));
    // The record changes and is projected again: hour 04 is dirty and the stored hour is outdated. Its rebuild fails after it deleted the old rows.
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='R4',labels='contraband' WHERE id='h4'`);
    await projectAll(db);
    assert.deepEqual(await dirtyHours(db), [iso(4)]);
    await failOnUsers(db);
    await assert.rejects(store.buildNext(long), /injected rollup failure/);
    assert.deepEqual(await hourDigest(db, iso(4)), before, 'the stored rows and the built marker are as they were');
    assert.deepEqual(await dirtyHours(db), [iso(4)], 'the change log is still there');
    const plan = await db.transaction(client => planDashboardHours(client, period), {readOnlySnapshot: true});
    assert.ok(plan.live.lo.length > 0 && plan.available.lo.length > 0, 'hour 04 is read live, the others from the pre-aggregation');
    await assertSummaryEqualsLegacy(db, period, 'rebuild failed');
    assert.equal((await new PgAuditStore(db).dashboard(scope, period)).total, 6);
    await stopFailing(db);
    assert.deepEqual(await store.buildNext(long), {outcome: 'built', hour: iso(4)});
    assert.deepEqual(await dirtyHours(db), []);
    assert.notDeepEqual(await hourDigest(db, iso(4)), before);
    await assertSummaryEqualsLegacy(db, period, 'rebuilt');
  });
});
// ---- business-admin: a failing rebuild is logged as dashboard_rollup ----
async function start(t: TestContext) {
  const server = await localCaseDatabase(), db = new Database(server.config, 'public');
  let business: ReturnType<typeof createBusinessAdmin> | undefined;
  t.after(async () => {
    t.mock.restoreAll();
    try { await business?.close(); } finally { try { await db.close(); } finally { await server.close(); } }
  });
  await migrateCaseSchema(db);
  business = createBusinessAdmin(server.config, 'http://127.0.0.1:1', undefined, undefined);
  await business.ready;
  return db;
}
async function waitFor(condition: () => Promise<boolean> | boolean, milliseconds: number) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await condition()) return true;
    await delay(50);
  }
  return condition();
}
test('business-admin logs a failing rebuild as dashboard_rollup, the hour stays live and the summary equals legacyDashboard', {timeout: 60000}, async t => {
  const db = await start(t);
  const logged: Record<string, any>[] = [];
  const originalError = console.error;
  t.mock.method(console, 'error', (...args: unknown[]) => {
    try { logged.push(JSON.parse(String(args[0]))); } catch { originalError(...args); }
  });
  await failOnUsers(db);
  // Two records of the same old hour (three hours ago): their hour has ended long enough to be built.
  const now = Date.now(), hour = Math.floor((now - 3 * 3600000) / 3600000) * 3600000;
  await insertAuditRecords(db, [record('live-1', new Date(hour + 600000).toISOString()), record('live-2', new Date(hour + 1200000).toISOString(), {risk_level: 'R4'})]);
  const failed = () => logged.filter(entry => entry.event === 'background_failure' && entry.task === 'dashboard_rollup');
  assert.equal(await waitFor(() => failed().length >= 1, 20000), true, 'the failure is logged');
  assert.equal(failed()[0].service, 'business-admin-server');
  assert.equal(await waitFor(async () => Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_index')).rows[0].n) === 2, 10000), true, 'the projection is not affected');
  assert.equal(logged.filter(entry => entry.task === 'dashboard_projection').length, 0);
  const marked = new Date(hour).toISOString().replace('.000Z', 'Z');
  assert.deepEqual(await builtHours(db), [], 'nothing was built');
  assert.deepEqual(await dirtyHours(db), [marked]);
  const dayStart = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
  const period: AuditPeriod = {days: 3, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record',
    start_at: new Date(dayStart - 86400000).toISOString(), end_at: new Date(dayStart + 2 * 86400000).toISOString()};
  assert.equal((await new PgAuditStore(db).dashboard(scope, period)).total, 2);
  await assertSummaryEqualsLegacy(db, period, 'while the rebuild fails');
  // The failure goes away: the next trigger builds the hour.
  await stopFailing(db);
  assert.equal(await waitFor(async () => (await builtHours(db)).length === 1, 20000), true);
  assert.deepEqual(await dirtyHours(db), []);
  await assertSummaryEqualsLegacy(db, period, 'after the rebuild');
});
