import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {PgDashboardRollupStore} from '../../src/data/security-audit/dashboard-rollup-store.js';
import {USER_ROLLUP_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import {auditInputServices, auditOutputServices} from '../../src/shared/security-audit-results.js';
import type {AuditRecordRow} from './generators/audit-records.js';
import {dashboardTables, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {buildHours, longAfter, rollupTables} from './helpers/dashboard-rollup-ops.js';
import {dayMs, fixtureRows, fixtureStart, hourMs, loadUserAuditFixture} from './helpers/audit-users-fixture.js';
import {allScopes, assertUsableEqualsDirect, emptyCompared, usableUserHours, wholeDays} from './helpers/user-rollup-checks.js';
import {userRollupTables} from './helpers/user-rollup-schema.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
// The user part of the Rollup_Builder (PG9 design, 3.3, U4): what the builder writes into the tables of migration 0049 for an hour and for a Beijing day
// equals, field by field, what the direct read of the audit table computes (helpers/user-rollup-reference.ts), through whole days, partial days,
// rebuilds after updates, retention cleanup and out-of-date versions.
const tables = [...dashboardTables, ...rollupTables, ...userRollupTables];
const at = (day: number, hour: number, minute = 30) => new Date(fixtureStart + day * dayMs + hour * hourMs + minute * 60000).toISOString();
/** The Beijing calendar date of day `day` of the fixture, as the day tables store it. */
const beijingDate = (day: number) => new Date(fixtureStart + day * dayMs + 8 * hourMs).toISOString().slice(0, 10);
const dayStart = (day: number) => new Date(fixtureStart + day * dayMs).toISOString().replace('.000Z', 'Z');
/**
 * One record in each hour of Beijing day `day`, so the day can be built whole. Users in two tenants, R4 records, realtime records of one unit seen in
 * every third hour, labels that repeat across hours, publication reviews and unlinked records.
 */
function wholeDayRows(day: number): AuditRecordRow[] {
  const rows: AuditRecordRow[] = [];
  for (let hour = 0; hour < 24; hour++) {
    const tenant = hour % 4 < 2 ? 'tenant-a' : 'tenant-b', account = 'whole-' + (hour % 5);
    const base = {
      bailian_request_id: null, data_id: null, provider_account_id: null, suggestion: null, content: null, scan_result: null, card_id: null, reconciled_to: null,
      request_time: at(day, hour), account_id: account, tenant_id: tenant, conversation_id: null, link_evidence: null, labels: null, risk_level: null as string | null,
    };
    const add = (kind: string, fields: Partial<AuditRecordRow> & {service_code: string; raw: Record<string, unknown>}) => {
      const id = `whole-${day}-${String(hour).padStart(2, '0')}-${kind}`;
      rows.push({...base, id, detection_request_id: 'det-' + id, ...fields});
    };
    add('cloud', {service_code: auditInputServices[hour % auditInputServices.length], risk_level: ['high', 'medium', 'low', 'none'][hour % 4], labels: ['ads,色情', 'ads', 'fraud,ads', null][hour % 4], raw: {source: 'provider_history'}});
    if (hour % 3 === 0) add('rt', {
      service_code: auditOutputServices[0], risk_level: ['R1', 'R4', 'R2'][hour % 9 / 3], conversation_id: 'conv-whole', link_evidence: {direction: 'output', message_id: 'msg-whole'},
      raw: {source: 'realtime_guardrail', direction: 'output', input_attribution: 'model_output', content_source: 'model_output', request_id: 'req-whole'},
    });
    if (hour % 6 === 1) add('pub', {service_code: 'card_publication_review', raw: {source: 'card_publication', status: hour % 12 === 1 ? 'rejected' : 'approved'}});
    if (hour % 8 === 2) add('unlinked', {service_code: auditInputServices[0], risk_level: 'high', labels: 'fraud', raw: {source: 'provider_history'}, account_id: null, tenant_id: null});
  }
  return rows;
}
async function load(db: Database, extra: AuditRecordRow[] = [], base = fixtureRows()) {
  await truncate(db, tables);
  await markProjectorCurrent(db);
  await loadUserAuditFixture(db, [...base, ...extra]);
  await projectAll(db);
}
const compare = (db: Database, where: string, scopes = allScopes) => assertUsableEqualsDirect(db, scopes, where);
const count = async (db: Database, table: string, where = 'true') => Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.${table} WHERE ${where}`)).rows[0].n);
const dumps = async (db: Database) => Object.fromEntries(await Promise.all(userRollupTables.map(async table =>
  [table, (await db.query<{t: string}>(`SELECT row_to_json(x)::text t FROM business_archive.${table} x`)).rows.map(row => row.t).sort()] as const)));
test('whole days: every built hour, every whole Beijing day from the hour rows and from the day tables, and the whole run equal the direct read', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, [...wholeDayRows(3), ...wholeDayRows(4)]);
    const built = await buildHours(db, Infinity);
    assert.ok(built > 100, 'hours built: ' + built);
    const usable = await usableUserHours(db);
    assert.deepEqual(wholeDays(usable), [dayStart(3), dayStart(4)].sort(), 'the two filled days are the only whole days');
    // The day tables hold exactly those days.
    assert.deepEqual((await db.query<{d: string}>('SELECT DISTINCT day::text d FROM business_archive.security_audit_user_days ORDER BY 1')).rows.map(row => row.d),
      [beijingDate(3), beijingDate(4)]);
    assert.deepEqual((await db.query<{d: string}>('SELECT DISTINCT day::text d FROM business_archive.security_audit_user_label_days ORDER BY 1')).rows.length, 2);
    const compared = await compare(db, 'whole days');
    assert.ok(compared.hours > 100 && compared.days === 2 * Object.keys(allScopes).length && compared.windows === Object.keys(allScopes).length, JSON.stringify(compared));
    assert.ok(compared.users > 500, JSON.stringify(compared));
    // The tables hold what the cases need: the unit of the filled days in several hours, labels, R4 and rejected reviews.
    assert.ok(await count(db, 'security_audit_user_unit_hours', `unit @> '"output"'::jsonb`) > 8);
    assert.ok(await count(db, 'security_audit_user_label_hours') > 30);
    assert.ok(await count(db, 'security_audit_user_hours', 'r4') > 3);
    assert.ok(await count(db, 'security_audit_user_hours', 'rejected_count>0') > 2);
    assert.ok(await count(db, 'security_audit_user_overview', `level='tenant' AND pub_status='rejected'`) > 0 && await count(db, 'security_audit_user_overview', `level='all' AND NOT linked`) > 0);
  });
});
test('a partial day: built hours are right on their own, the day tables stay empty until the 24th hour is built', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, wholeDayRows(3));
    const store = new PgDashboardRollupStore(db);
    // Build the filled day's hours one at a time, newest first (the builder's order) and look at the day tables after each.
    const dayHours = Array.from({length: 24}, (_, hour) => new Date(Date.parse(dayStart(3)) + hour * hourMs).toISOString().replace('.000Z', 'Z'));
    const date = beijingDate(3);
    const dayRows = async () => (await count(db, 'security_audit_user_days', `day='${date}'`)) + (await count(db, 'security_audit_user_label_days', `day='${date}'`));
    const builtOfDay = async () => (await usableUserHours(db)).filter(hour => dayHours.includes(hour));
    let guard = 0;
    for (;;) {
      const result = await store.buildNext(longAfter);
      assert.equal(result.outcome, 'built');
      const done = await builtOfDay();
      if (done.length < 24) assert.equal(await dayRows(), 0, `${done.length} hours of the day built: no day rows`);
      else break;
      assert.ok(++guard < 1000);
    }
    assert.ok(await dayRows() > 0, 'the day is written by the transaction that builds its last hour');
    await compare(db, 'partial day, day complete', {root: allScopes.rootProfile, tenantA: allScopes.tenantAProfile});
    // Some hours outside the day are still unbuilt at this point: the comparison only covers hours that are usable, and it ran on them.
    const rest = await buildHours(db, Infinity);
    assert.ok(rest > 0, 'hours were left over');
    await compare(db, 'partial day, all built');
  });
});
test('a rebuild after an update of a record: risk, labels, account, reconciliation and link_evidence each change the hour and the day, and the tables follow', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, wholeDayRows(3));
    await buildHours(db, Infinity);
    await compare(db, 'before updates', {root: allScopes.rootProfile});
    const pick = async (id: string) => (await db.query<{request_time: string}>('SELECT request_time::text FROM business_archive.security_audit_records WHERE id=$1', [id])).rows[0].request_time;
    const updates: [string, string, unknown[]][] = [
      ['whole-3-04-cloud', 'risk_level=$2', ['none']], ['whole-3-05-cloud', 'labels=$2', ['spam,政治']], ['whole-3-06-rt', 'link_evidence=$2::jsonb', [JSON.stringify({direction: 'input', message_id: 'msg-whole'})]],
      ['whole-3-09-rt', 'link_evidence=$2::jsonb', [JSON.stringify({direction: 'output', message_id: 'msg-other'})]], ['whole-3-07-cloud', 'account_id=$2', ['moved-account']],
      ['whole-3-10-cloud', 'tenant_id=$2', [null]], ['whole-3-11-cloud', 'raw=raw||$2::jsonb', [JSON.stringify({excluded_test_data: true})]], ['whole-3-13-cloud', 'risk_level=$2', ['R4']],
      ['whole-3-14-cloud', 'reconciled_to=$2', ['whole-3-15-cloud']],
    ];
    for (const [id, set, args] of updates) {
      assert.ok(await pick(id), id);
      const before = await dumps(db);
      await db.query(`UPDATE business_archive.security_audit_records SET ${set} WHERE id=$1`, [id, ...args]);
      // Queued, then with a change-log row for its hour: either way the hour of the record cannot be read from the tables until it is rebuilt.
      const markers = await count(db, 'security_audit_dashboard_rollup_hours');
      assert.equal((await usableUserHours(db)).length, markers - 1, id + ': the hour of the queued record is not usable');
      await projectAll(db);
      assert.equal((await usableUserHours(db)).length, markers - 1, id + ': nor with a change-log row');
      assert.equal(await buildHours(db, Infinity), 1, id + ': one hour rebuilt');
      assert.notDeepEqual(await dumps(db), before, id + ': the tables changed');
      await compare(db, 'after update of ' + id, {root: allScopes.rootProfile, tenantA: allScopes.tenantAProfile, tenantB: allScopes.tenantB});
    }
  });
});
test('retention cleanup: the cascaded delete marks the hour, the rebuild drops the deleted records from hour and day tables, and an emptied hour has no rows', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, wholeDayRows(3));
    await buildHours(db, Infinity);
    const remove = async (where: string) => db.transaction(async client => {
      await client.query(`SELECT set_config('xyuno.retention','on',true)`);
      return (await client.query(`DELETE FROM business_archive.security_audit_records WHERE ${where}`)).rowCount ?? 0;
    });
    // Some records of one hour; then every record of another hour.
    assert.ok(await remove(`id LIKE 'whole-3-04-%'`) >= 1);
    await projectAll(db);
    assert.ok(await buildHours(db, Infinity) >= 1);
    await compare(db, 'after a partial cleanup', {root: allScopes.rootProfile, tenantA: allScopes.tenantAProfile});
    const emptied = new Date(Date.parse(dayStart(3)) + 12 * hourMs).toISOString().replace('.000Z', 'Z');
    assert.ok(await remove(`request_time>=$$${emptied}$$::timestamptz AND request_time<$$${emptied}$$::timestamptz+interval '1 hour'`) >= 1);
    await projectAll(db);
    assert.ok(await buildHours(db, Infinity) >= 1);
    for (const table of ['security_audit_user_overview', 'security_audit_user_hours', 'security_audit_user_label_hours', 'security_audit_user_unit_hours'])
      assert.equal(await count(db, table, `hour='${emptied}'`), 0, table + ' of the emptied hour');
    assert.equal(await count(db, 'security_audit_dashboard_rollup_hours', `hour='${emptied}' AND users_rollup_version=${USER_ROLLUP_VERSION}`), 1, 'the marker stays, with the user version');
    await compare(db, 'after the emptied hour', allScopes);
    // The day still has 24 markers, so it is written again without the deleted records.
    assert.ok(wholeDays(await usableUserHours(db)).includes(dayStart(3)));
  });
});
test('an out-of-date user version rebuilds the user part alone and leaves the dashboard part, the change log and the marker time alone', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, wholeDayRows(3));
    await buildHours(db, Infinity);
    const dashboard = async () => ({
      rollup: (await db.query<{t: string}>('SELECT row_to_json(x)::text t FROM business_archive.security_audit_dashboard_rollup x')).rows.map(row => row.t).sort(),
      users: (await db.query<{t: string}>('SELECT row_to_json(x)::text t FROM business_archive.security_audit_dashboard_rollup_users x')).rows.map(row => row.t).sort(),
      days: (await db.query<{t: string}>('SELECT row_to_json(x)::text t FROM business_archive.security_audit_dashboard_user_days x')).rows.map(row => row.t).sort(),
      markers: (await db.query<{t: string}>('SELECT hour::text||rollup_version||projector_version||built_at::text t FROM business_archive.security_audit_dashboard_rollup_hours')).rows.map(row => row.t).sort(),
    });
    const target = new Date(Date.parse(dayStart(3)) + 5 * hourMs).toISOString().replace('.000Z', 'Z');
    const beforeDashboard = await dashboard(), beforeUser = await dumps(db);
    // As after 0049 on an existing database (version 0 and the new tables empty), and as after a bump of USER_ROLLUP_VERSION: the hour is a candidate.
    await db.query('UPDATE business_archive.security_audit_dashboard_rollup_hours SET users_rollup_version=0 WHERE hour=$1::timestamptz', [target]);
    for (const table of ['security_audit_user_overview', 'security_audit_user_hours', 'security_audit_user_label_hours', 'security_audit_user_unit_hours'])
      await db.query(`DELETE FROM business_archive.${table} WHERE hour=$1::timestamptz`, [target]);
    assert.ok(!(await usableUserHours(db)).includes(target));
    const store = new PgDashboardRollupStore(db);
    assert.deepEqual(await store.buildNext(longAfter), {outcome: 'built', hour: target});
    assert.deepEqual(await store.buildNext(longAfter), {outcome: 'none'}, 'nothing else needs a rebuild');
    assert.deepEqual(await dashboard(), beforeDashboard, 'the dashboard part, the change log and the marker times are untouched');
    assert.deepEqual(await dumps(db), beforeUser, 'the user part is the same as before the version went out of date');
    assert.ok((await usableUserHours(db)).includes(target));
    // Hours that were built before the user version existed, all at once: each is rebuilt, newest first.
    await db.query('UPDATE business_archive.security_audit_dashboard_rollup_hours SET users_rollup_version=0');
    for (const table of userRollupTables) await db.query(`DELETE FROM business_archive.${table}`);
    assert.equal(await usableUserHours(db).then(list => list.length), 0);
    const built = await buildHours(db, Infinity);
    assert.equal(built, await count(db, 'security_audit_dashboard_rollup_hours'));
    assert.deepEqual(await dashboard(), beforeDashboard);
    assert.deepEqual(await dumps(db), beforeUser);
    await compare(db, 'after the rebuild of every hour', allScopes);
  });
});
test('an out-of-date dashboard version rebuilds both parts, and a day with an hour whose user version is out of date is not written', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, wholeDayRows(3));
    await buildHours(db, Infinity);
    const target = new Date(Date.parse(dayStart(3)) + 7 * hourMs).toISOString().replace('.000Z', 'Z');
    const dayDate = beijingDate(3);
    const before = await dumps(db);
    // Dashboard version: both parts of the hour; the user rows go missing first, to show that they are written again.
    await db.query('UPDATE business_archive.security_audit_dashboard_rollup_hours SET rollup_version=0 WHERE hour=$1::timestamptz', [target]);
    await db.query('DELETE FROM business_archive.security_audit_user_hours WHERE hour=$1::timestamptz', [target]);
    assert.equal(await buildHours(db, Infinity), 1);
    assert.deepEqual(await dumps(db), before);
    // User version: the hour is out of date, so the day is not usable and not written again while the hour waits for its rebuild.
    await db.query('UPDATE business_archive.security_audit_dashboard_rollup_hours SET users_rollup_version=0 WHERE hour=$1::timestamptz', [target]);
    await db.query('DELETE FROM business_archive.security_audit_user_days WHERE day=$1::date', [dayDate]);
    await db.query('DELETE FROM business_archive.security_audit_user_label_days WHERE day=$1::date', [dayDate]);
    // Another hour of the day is rebuilt (its dashboard version is out of date) while `target` is not: the day stays unwritten.
    const other = new Date(Date.parse(dayStart(3)) + 9 * hourMs).toISOString().replace('.000Z', 'Z');
    await db.query('UPDATE business_archive.security_audit_dashboard_rollup_hours SET rollup_version=0 WHERE hour=$1::timestamptz', [other]);
    const store = new PgDashboardRollupStore(db);
    const first = await store.buildNext(longAfter);
    assert.equal(first.outcome, 'built');
    // `other` is later than `target`, so it goes first; `target` is built in the next call and writes the day.
    assert.equal((first as {hour: string}).hour, other);
    assert.equal(await count(db, 'security_audit_user_days', `day='${dayDate}'`), 0);
    assert.equal(await count(db, 'security_audit_user_label_days', `day='${dayDate}'`), 0);
    assert.deepEqual(await store.buildNext(longAfter), {outcome: 'built', hour: target});
    assert.deepEqual(await dumps(db), before);
  });
});
