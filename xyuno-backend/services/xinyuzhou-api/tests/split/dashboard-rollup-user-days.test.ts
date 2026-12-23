import assert from 'node:assert/strict';
import test from 'node:test';
import type {PoolClient} from 'pg';
import type {Database} from '../../src/data/database.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgDashboardRollupStore} from '../../src/data/security-audit/dashboard-rollup-store.js';
import {planDashboardHours} from '../../src/data/security-audit/dashboard-rollup-summary.js';
import type {AuditPeriod, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditInputServices} from '../../src/shared/security-audit-results.js';
import {insertAuditRecords, type AuditRecordRow} from './generators/audit-records.js';
import {dashboardTables, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {buildHours, rollupTables, scenarioPeriod} from './helpers/dashboard-rollup-ops.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
// capacity-remediation 17.11, unique users per Beijing day: the Rollup_Builder keeps security_audit_dashboard_user_days equal to the union of the user
// rows of the 24 hours of a day (rewritten inside every hour build of a day with 24 built markers), and the summary reads a day from that table only
// when all of its 24 hours are available. These examples pin the rewrite, the plan and the summary for whole days, partial days and the day boundary.
const hourMs = 3600000, dayMs = 86400000;
/** Period day 0 is Beijing 2026-01-11. */
const firstDay = 10, dayStart = (day: number) => Date.parse('2026-01-01T00:00:00+08:00') + (firstDay + day) * dayMs;
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
const everyone: AuditScope = {superadmin: true, include_risk_profile: true};
const tables = [...dashboardTables, ...rollupTables];
let sequence = 0;
/** One linked request-stage record of `account` (tenant by its number) at `ms`; the id carries a sequence so the same account can appear many times. */
function record(ms: number, account: string, direction: 'input' | 'output' = 'input'): AuditRecordRow {
  const n = ++sequence;
  return {
    id: `ud-${n}-${account}`, detection_request_id: 'det-' + n, service_code: auditInputServices[0], bailian_request_id: null, data_id: null, provider_account_id: null,
    request_time: new Date(ms).toISOString(), risk_level: n % 3 ? 'R1' : null, labels: null, suggestion: null, content: 'x', scan_result: null,
    raw: {source: 'realtime_guardrail', direction, status: 'detected', modality: 'text'},
    account_id: account, tenant_id: 'tenant-' + (Number(account.replace(/\D/g, '')) % 2), card_id: null, conversation_id: null, link_evidence: null, reconciled_to: null,
  };
}
/** Records at the given hours of a day (hour index within the day) for the given accounts: accounts[(hour + k) % length] for k in 0..1. */
const day = (d: number, hours: number[], accounts: string[]) => hours.flatMap(hour => [0, 1].map(k =>
  record(dayStart(d) + hour * hourMs + 600000 * (k + 1), accounts[(hour + k) % accounts.length], (hour + k) % 2 ? 'input' : 'output')));
const all24 = Array.from({length: 24}, (_, hour) => hour);
async function load(db: Database, rows: AuditRecordRow[]) {
  await truncate(db, tables);
  await insertAuditRecords(db, rows);
  await markProjectorCurrent(db);
  await projectAll(db);
}
const plan = (db: Database, period: AuditPeriod) => db.transaction(client => planDashboardHours(client, period), {readOnlySnapshot: true});
const period = (first: number, days: number) => scenarioPeriod(firstDay + first, days);
/** The day table, one text per row, sorted. */
const dayRows = async (db: Database) => (await db.query<{t: string}>(
  `SELECT (day::text||'|'||tenant_id||'|'||account_id||'|'||r4||source||match_model_id||match_model_version||match_policy_ref||match_policy_version||'|'||views) AS t
   FROM business_archive.security_audit_dashboard_user_days ORDER BY 1`)).rows.map(row => row.t);
/** What the day table has to hold for the days that have all 24 hours built: the union of the hour user rows, grouped by Beijing day. */
const expectedDayRows = async (db: Database) => (await db.query<{t: string}>(
  `SELECT ((u.hour AT TIME ZONE 'Asia/Shanghai')::date::text||'|'||u.tenant_id||'|'||u.account_id||'|'||u.r4||u.source||u.match_model_id||u.match_model_version||u.match_policy_ref||u.match_policy_version||'|'||bit_or(u.views)) AS t
   FROM business_archive.security_audit_dashboard_rollup_users u
   WHERE (u.hour AT TIME ZONE 'Asia/Shanghai')::date IN (SELECT (h.hour AT TIME ZONE 'Asia/Shanghai')::date FROM business_archive.security_audit_dashboard_rollup_hours h GROUP BY 1 HAVING count(*)=24)
   GROUP BY (u.hour AT TIME ZONE 'Asia/Shanghai')::date,u.tenant_id,u.account_id,u.r4,u.source,u.match_model_id,u.match_model_version,u.match_policy_ref,u.match_policy_version ORDER BY 1`)).rows.map(row => row.t);
const accountsOf = (rows: string[], date: string) => [...new Set(rows.filter(row => row.startsWith(date + '|')).map(row => row.split('|')[2]))].sort();
async function equalsLegacy(db: Database, p: AuditPeriod, where: string) {
  const store = new PgAuditStore(db);
  let users = 0;
  for (const [dimension, scenario] of [['all', 'all'], ['all', 'input'], ['all', 'output'], ['contentModeration', 'all'], ['all', 'card']] as const) {
    const expected = await store.legacyDashboard(everyone, p, dimension, scenario);
    const {unprojected_count, ...actual} = await store.dashboard(everyone, p, dimension, scenario);
    assert.deepStrictEqual(actual, expected, `${where} ${dimension}/${scenario}`);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), `${where} ${dimension}/${scenario} (serialized)`);
    users += expected.unique_user_count;
    void unprojected_count;
  }
  return users;
}
/** unique_user_count of the summary for dimension all, scenario all. */
const uniqueUsers = async (db: Database, p: AuditPeriod) => (await new PgAuditStore(db).dashboard(everyone, p, 'all', 'all')).unique_user_count;

test('a day with 24 built hours has the OR of its hour rows in the day table; a day with 23 has none; the Beijing day boundary splits at 16:00 UTC', async () => {
  await withCaseDatabase(async db => {
    await load(db, [
      ...day(0, all24, ['acct-1', 'acct-2', 'acct-3']), ...day(1, all24, ['acct-3', 'acct-4']), ...day(2, all24.slice(0, 23), ['acct-5', 'acct-6']),
      // The last instant of day 0 (15:59:59.999 UTC) and the first of day 1 (16:00:00 UTC) belong to different days.
      record(dayStart(1) - 1, 'edge-a'), record(dayStart(1), 'edge-b'),
    ]);
    assert.equal(await buildHours(db, Infinity), 24 * 2 + 23);
    const rows = await dayRows(db);
    assert.ok(rows.length > 6);
    assert.deepStrictEqual(rows, await expectedDayRows(db));
    assert.deepStrictEqual(accountsOf(rows, '2026-01-11'), ['acct-1', 'acct-2', 'acct-3', 'edge-a']);
    assert.deepStrictEqual(accountsOf(rows, '2026-01-12'), ['acct-3', 'acct-4', 'edge-b']);
    assert.deepStrictEqual(accountsOf(rows, '2026-01-13'), [], 'the day with 23 built hours has no rows');
    // One hour of day 0 with several bits for one user: the day row carries the OR of the hour rows.
    const bits = (await db.query<{views: number}>(`SELECT bit_or(views) views FROM business_archive.security_audit_dashboard_rollup_users WHERE account_id='acct-1' AND hour>=$1::timestamptz AND hour<$2::timestamptz`,
      [iso(dayStart(0)), iso(dayStart(1))])).rows[0].views;
    assert.equal((await db.query<{views: number}>(`SELECT bit_or(views) views FROM business_archive.security_audit_dashboard_user_days WHERE account_id='acct-1' AND day='2026-01-11'`)).rows[0].views, bits);
  });
});

test('the plan reads whole days from the day table, the other available hours from the hour table, and the rest live', async () => {
  await withCaseDatabase(async db => {
    await load(db, [...day(0, all24, ['acct-1', 'acct-2']), ...day(1, all24, ['acct-3', 'acct-4']), ...day(2, all24.slice(0, 23), ['acct-5', 'acct-6']), ...day(3, [5], ['acct-7'])]);
    await buildHours(db, Infinity);
    // Four Beijing days: days 0 and 1 are whole, day 2 has 23 available hours and day 3 one; the other hours of days 2 and 3 are live.
    const four = await plan(db, period(0, 4));
    assert.deepStrictEqual(four.days, {lo: ['2026-01-11'], hi: ['2026-01-13']});
    assert.deepStrictEqual(four.hourly, {lo: [iso(dayStart(2)), iso(dayStart(3) + 5 * hourMs)], hi: [iso(dayStart(2) + 23 * hourMs), iso(dayStart(3) + 6 * hourMs)]});
    assert.deepStrictEqual(four.live, {lo: [iso(dayStart(2) + 23 * hourMs), iso(dayStart(3) + 6 * hourMs)], hi: [iso(dayStart(3) + 5 * hourMs), iso(dayStart(4))]});
    assert.deepStrictEqual(four.available, {lo: [iso(dayStart(0)), iso(dayStart(3) + 5 * hourMs)], hi: [iso(dayStart(2) + 23 * hourMs), iso(dayStart(3) + 6 * hourMs)]});
    // Every available hour is in exactly one of days and hourly.
    const hoursOf = (lo: string[], hi: string[]) => lo.flatMap((from, i) => Array.from({length: (Date.parse(hi[i]) - Date.parse(from)) / hourMs}, (_, h) => Date.parse(from) + h * hourMs));
    const inDays = hoursOf([iso(dayStart(0))], [iso(dayStart(2))]);
    assert.deepStrictEqual([...inDays, ...hoursOf(four.hourly.lo, four.hourly.hi)].sort(), hoursOf(four.available.lo, four.available.hi).sort());
    // A period that starts 8 hours after the first Beijing midnight (UTC midnight) holds day 1 whole and only a part of day 0.
    const shifted = {...period(0, 2), start_at: iso(dayStart(0) + 8 * hourMs), end_at: iso(dayStart(2) + 8 * hourMs)};
    const split = await plan(db, shifted);
    assert.deepStrictEqual(split.days, {lo: ['2026-01-12'], hi: ['2026-01-13']});
    assert.deepStrictEqual(split.hourly, {lo: [iso(dayStart(0) + 8 * hourMs), iso(dayStart(2))], hi: [iso(dayStart(1)), iso(dayStart(2) + 8 * hourMs)]});
    // A day with a single usable hour is not whole when the period ends inside it.
    const cut = await plan(db, {...period(0, 1), end_at: iso(dayStart(1) - hourMs)});
    assert.deepStrictEqual(cut.days, {lo: [], hi: []});
    assert.equal(cut.hourly.lo.length, 1);
  });
});

test('the summary equals the legacy path for whole days, partial days, a period that crosses day boundaries and one that starts inside a day', async () => {
  await withCaseDatabase(async db => {
    // acct-day appears only inside a whole day, acct-hour only in a partial day, acct-live in a projected but unbuilt hour, acct-mem only as an unprojected record.
    await load(db, [...day(0, all24, ['acct-1', 'acct-2']), record(dayStart(0) + 3 * hourMs + 1000, 'acct-day'),
      ...day(1, all24, ['acct-2', 'acct-3']), ...day(2, all24.slice(0, 23), ['acct-4', 'acct-5']), record(dayStart(2) + 4 * hourMs + 1000, 'acct-hour')]);
    await buildHours(db, Infinity);
    await insertAuditRecords(db, [record(dayStart(2) + 23 * hourMs + 1000, 'acct-live')]);
    await projectAll(db);
    await insertAuditRecords(db, [record(dayStart(3) + 2 * hourMs, 'acct-mem')]);
    assert.equal(Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_queue')).rows[0].n), 1, 'only acct-mem is unprojected');
    for (const [where, p] of [
      ['whole days only', period(0, 2)], ['whole days with a partial day and live hours', period(0, 4)], ['partial day only', period(2, 1)],
      ['inside one day', {...period(0, 1), start_at: iso(dayStart(0) + 5 * hourMs), end_at: iso(dayStart(0) + 20 * hourMs)}],
      ['across a day boundary', {...period(0, 2), start_at: iso(dayStart(0) + 12 * hourMs), end_at: iso(dayStart(1) + 12 * hourMs)}],
      ['starting at UTC midnight', {...period(0, 3), start_at: iso(dayStart(0) + 8 * hourMs), end_at: iso(dayStart(3) + 8 * hourMs)}],
    ] as [string, AuditPeriod][]) {
      assert.ok(await equalsLegacy(db, p, where) > 0, where);
    }
    // Each part contributed: the two whole days hold acct-1..3 and acct-day; the four days add the partial day (acct-4, acct-5, acct-hour), acct-live and acct-mem.
    assert.equal(await uniqueUsers(db, period(0, 2)), 4);
    assert.equal(await uniqueUsers(db, period(0, 4)), 4 + 3 + 1 + 1);
  });
});

test('the day table is read for whole days only: tampered rows change the result of a whole day and are ignored for a day with a dirty hour', async () => {
  await withCaseDatabase(async db => {
    await load(db, [...day(0, all24, ['acct-1', 'acct-2']), ...day(1, all24, ['acct-3', 'acct-4'])]);
    await buildHours(db, Infinity);
    assert.equal(await uniqueUsers(db, period(0, 2)), 4);
    const cellOf = `SELECT r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version,views FROM business_archive.security_audit_dashboard_user_days LIMIT 1`;
    const cell = (await db.query<Record<string, unknown>>(cellOf)).rows[0];
    const poison = () => db.query(`INSERT INTO business_archive.security_audit_dashboard_user_days(day,tenant_id,account_id,r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version,views)
      VALUES('2026-01-11','tenant-0','poison',$1,$2,$3,$4,$5,$6,$7)`, [cell.r4, cell.source, cell.match_model_id, cell.match_model_version, cell.match_policy_ref, cell.match_policy_version, 0xffffff]);
    await poison();
    assert.equal(await uniqueUsers(db, period(0, 2)), 5, 'a row of the day table is counted for a whole day');
    assert.equal(await uniqueUsers(db, period(1, 1)), 2, 'a day outside the period is not read');
    // A change log row on one hour of day 0: the day is not whole, its users come from the hour rows again, and the stale day table is not read.
    await db.query(`INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour) VALUES($1::timestamptz)`, [iso(dayStart(0) + 7 * hourMs)]);
    assert.equal(await uniqueUsers(db, period(0, 2)), 4);
    assert.deepStrictEqual((await plan(db, period(0, 2))).days, {lo: ['2026-01-12'], hi: ['2026-01-13']});
    // Rebuilding the hour removes the change log row and rewrites the day: the poison row is gone.
    await buildHours(db, 1);
    assert.deepStrictEqual(accountsOf(await dayRows(db), '2026-01-11'), ['acct-1', 'acct-2']);
    assert.equal(await uniqueUsers(db, period(0, 2)), 4);
  });
});

test('rebuilding one hour rewrites the day rows: a changed record, a cleanup and a hour that lost all its records', async () => {
  await withCaseDatabase(async db => {
    const rows = [...day(0, all24, ['acct-1', 'acct-2']), record(dayStart(0) + 9 * hourMs + 5000, 'acct-a'), record(dayStart(0) + 15 * hourMs + 5000, 'acct-b'),
      record(dayStart(0) + 20 * hourMs + 5000, 'acct-c'), ...day(1, all24, ['acct-3'])];
    await load(db, rows);
    await buildHours(db, Infinity);
    assert.deepStrictEqual(accountsOf(await dayRows(db), '2026-01-11'), ['acct-1', 'acct-2', 'acct-a', 'acct-b', 'acct-c']);
    const idOf = (account: string) => rows.find(row => row.account_id === account)!.id;
    // A record moves to another user.
    await db.query(`UPDATE business_archive.security_audit_records SET account_id='acct-moved' WHERE id=$1`, [idOf('acct-a')]);
    await projectAll(db);
    assert.equal((await plan(db, period(0, 1))).days.lo.length, 0, 'the hour is dirty, so the day is not read');
    assert.equal(await equalsLegacy(db, period(0, 2), 'dirty hour') > 0, true);
    assert.equal(await buildHours(db, Infinity), 1);
    assert.deepStrictEqual(accountsOf(await dayRows(db), '2026-01-11'), ['acct-1', 'acct-2', 'acct-b', 'acct-c', 'acct-moved']);
    assert.deepStrictEqual(await dayRows(db), await expectedDayRows(db));
    assert.equal((await plan(db, period(0, 1))).days.lo.length, 1);
    assert.ok(await equalsLegacy(db, period(0, 2), 'after the rewrite') > 0);
    // Retention cleanup deletes a record; the cascade empties the index row, the hour is rebuilt without that user.
    await db.transaction(async client => {
      await client.query(`SELECT set_config('xyuno.retention','on',true)`);
      await client.query('DELETE FROM business_archive.security_audit_records WHERE id=$1', [idOf('acct-b')]);
    });
    assert.equal((await plan(db, period(0, 1))).days.lo.length, 0);
    assert.ok(await equalsLegacy(db, period(0, 2), 'cleanup, before the rebuild') > 0);
    await buildHours(db, Infinity);
    assert.deepStrictEqual(accountsOf(await dayRows(db), '2026-01-11'), ['acct-1', 'acct-2', 'acct-c', 'acct-moved']);
    // Cleanup removes every record of an hour: its marker stays, the day stays whole and loses the users that only lived there.
    const ids = (await db.query<{id: string}>(`SELECT id FROM business_archive.security_audit_records WHERE request_time>=$1::timestamptz AND request_time<$2::timestamptz`,
      [iso(dayStart(0) + 20 * hourMs), iso(dayStart(0) + 21 * hourMs)])).rows.map(row => row.id);
    assert.ok(ids.includes(idOf('acct-c')));
    await db.transaction(async client => {
      await client.query(`SELECT set_config('xyuno.retention','on',true)`);
      await client.query('DELETE FROM business_archive.security_audit_records WHERE id=ANY($1::text[])', [ids]);
    });
    await buildHours(db, Infinity);
    assert.equal(Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_users WHERE hour=$1::timestamptz`, [iso(dayStart(0) + 20 * hourMs)])).rows[0].n), 0);
    assert.equal(Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1::timestamptz`, [iso(dayStart(0) + 20 * hourMs)])).rows[0].n), 1);
    assert.deepStrictEqual(await dayRows(db), await expectedDayRows(db));
    assert.equal((await plan(db, period(0, 1))).days.lo.length, 1, 'the day is whole again');
    assert.ok(await equalsLegacy(db, period(0, 2), 'hour emptied by cleanup') > 0);
  });
});

test('an hour built with an expired version makes its day unreadable until it is rebuilt, and the rebuild rewrites the day', async () => {
  await withCaseDatabase(async db => {
    await load(db, [...day(0, all24, ['acct-1', 'acct-2']), ...day(1, all24, ['acct-3', 'acct-4'])]);
    await buildHours(db, Infinity);
    const before = await dayRows(db);
    for (const column of ['rollup_version', 'projector_version']) {
      await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET ${column}=0 WHERE hour=$1::timestamptz`, [iso(dayStart(1) + 11 * hourMs)]);
      const expired = await plan(db, period(0, 2));
      assert.deepStrictEqual(expired.days, {lo: ['2026-01-11'], hi: ['2026-01-12']}, column);
      assert.equal(expired.live.lo.length, 1, column);
      assert.ok(await equalsLegacy(db, period(0, 2), column + ' expired') > 0);
      // The day table keeps the rows of the old build, but nothing reads them while the hour is expired.
      await db.query(`UPDATE business_archive.security_audit_dashboard_user_days SET views=views|1 WHERE day='2026-01-12'`);
      assert.ok(await equalsLegacy(db, period(0, 2), column + ' expired with stale day rows') > 0);
      assert.equal(await buildHours(db, Infinity), 1, column);
      assert.deepStrictEqual(await dayRows(db), before, column);
      assert.deepStrictEqual((await plan(db, period(0, 2))).days, {lo: ['2026-01-11'], hi: ['2026-01-13']}, column);
    }
  });
});

test('two hours of one day built at the same time leave the day rows of both: the second build waits for the day lock and rewrites after the first commits', async () => {
  await withCaseDatabase(async db => {
    const first = dayStart(0) + 4 * hourMs, second = dayStart(0) + 17 * hourMs;
    await load(db, [...day(0, all24, ['acct-1', 'acct-2', 'acct-3']), record(first + 1000, 'acct-old-1'), record(second + 1000, 'acct-old-2')]);
    await buildHours(db, Infinity);
    // Each of the two hours changes users, so a day rewrite that misses the other hour's new rows is visible.
    for (const [hour, account] of [[first, 'acct-new-1'], [second, 'acct-new-2']] as const)
      await db.query(`UPDATE business_archive.security_audit_records SET account_id=$2 WHERE account_id=$3 AND request_time>=$1::timestamptz AND request_time<$1::timestamptz+interval '1 hour'`,
        [iso(hour), account, hour === first ? 'acct-old-1' : 'acct-old-2']);
    await projectAll(db);
    const store = new PgDashboardRollupStore(db) as unknown as {build(client: PoolClient, hour: string): Promise<{outcome: string}>};
    const waiting = async () => Number((await db.query<{n: string}>(`SELECT count(*) n FROM pg_locks WHERE locktype='advisory' AND NOT granted`)).rows[0].n);
    let secondDone!: Promise<unknown>;
    const firstDone = db.transaction(async client => {
      assert.equal((await store.build(client, iso(first))).outcome, 'built');
      // The second hour is built in another transaction while this one still holds the day lock; it has to wait for it.
      secondDone = db.transaction(client2 => store.build(client2, iso(second)));
      for (let waited = 0; waited < 100 && !await waiting(); waited++) await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(await waiting(), 1, 'the second build waits for the day lock');
    });
    await firstDone;
    await secondDone;
    const rows = await dayRows(db);
    assert.deepStrictEqual(rows, await expectedDayRows(db));
    assert.ok(accountsOf(rows, '2026-01-11').includes('acct-new-1') && accountsOf(rows, '2026-01-11').includes('acct-new-2'));
    assert.ok(!accountsOf(rows, '2026-01-11').includes('acct-old-1') && !accountsOf(rows, '2026-01-11').includes('acct-old-2'));
    assert.equal(await equalsLegacy(db, period(0, 1), 'after the concurrent builds') > 0, true);
  });
});

test('the last two missing hours of a day built at the same time still produce the day rows', async () => {
  await withCaseDatabase(async db => {
    const first = dayStart(0) + 4 * hourMs, second = dayStart(0) + 17 * hourMs;
    await load(db, day(0, all24, ['acct-1', 'acct-2', 'acct-3']));
    // Build every hour of the day except two: they are the last two markers of the day.
    const store = new PgDashboardRollupStore(db) as unknown as {build(client: PoolClient, hour: string): Promise<{outcome: string}>};
    for (let hour = 0; hour < 24; hour++) {
      const ms = dayStart(0) + hour * hourMs;
      if (ms !== first && ms !== second) await db.transaction(client => store.build(client, iso(ms)));
    }
    assert.deepStrictEqual(await dayRows(db), [], 'no day rows while 22 hours are built');
    const waiting = async () => Number((await db.query<{n: string}>(`SELECT count(*) n FROM pg_locks WHERE locktype='advisory' AND NOT granted`)).rows[0].n);
    let secondDone!: Promise<unknown>;
    await db.transaction(async client => {
      await store.build(client, iso(first));
      secondDone = db.transaction(client2 => store.build(client2, iso(second)));
      for (let waited = 0; waited < 100 && !await waiting(); waited++) await new Promise(resolve => setTimeout(resolve, 50));
    });
    await secondDone;
    const rows = await dayRows(db);
    assert.ok(rows.length >= 3);
    assert.deepStrictEqual(rows, await expectedDayRows(db));
    assert.deepStrictEqual((await plan(db, period(0, 1))).days, {lo: ['2026-01-11'], hi: ['2026-01-12']});
  });
});
