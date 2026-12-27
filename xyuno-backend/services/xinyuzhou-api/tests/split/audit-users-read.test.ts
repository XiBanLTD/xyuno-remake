import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {legacyReadAuditUsers, readAuditUsers, readAuditUserExport, legacyReadAuditUserExport} from '../../src/data/security-audit/users.js';
import {PROJECTOR_VERSION, ROLLUP_VERSION, USER_ROLLUP_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import {auditInputServices, auditOutputServices} from '../../src/shared/security-audit-results.js';
import type {AuditRecordRow} from './generators/audit-records.js';
import {assertReadsEqualDirect, capture, emptyKinds, everything, setProjectionState} from './helpers/audit-users-read-checks.js';
import {dashboardTables, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {buildHours, rollupTables} from './helpers/dashboard-rollup-ops.js';
import {dayMs, filter, fixturePeriod, fixtureRows, fixtureScopes, fixtureStart, hourMs, loadUserAuditFixture} from './helpers/audit-users-fixture.js';
import {userRollupTables} from './helpers/user-rollup-schema.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
// The user list and its export over the pre-aggregation (PG9 design, U5 and U6) on fixed datasets: field by field and as JSON text equal to the direct
// read, with whole days, other available hours and Live hours, and with the statements that show which of them a read used.
const tables = [...dashboardTables, ...rollupTables, ...userRollupTables];
const at = (day: number, hour: number, minute = 30) => new Date(fixtureStart + day * dayMs + hour * hourMs + minute * 60000).toISOString();
/** One record in each hour of Beijing day `day` (the fixture's own rows leave hours empty), so the day can be built whole; users in two tenants, R4, units, labels. */
function wholeDayRows(day: number): AuditRecordRow[] {
  const rows: AuditRecordRow[] = [];
  for (let hour = 0; hour < 24; hour++) {
    const id = `whole-${day}-${String(hour).padStart(2, '0')}`;
    rows.push({
      id, detection_request_id: 'det-' + id, bailian_request_id: null, data_id: null, provider_account_id: null, suggestion: null, content: null, scan_result: null, card_id: null, reconciled_to: null,
      service_code: hour % 3 === 0 ? auditOutputServices[0] : auditInputServices[hour % auditInputServices.length], request_time: at(day, hour),
      risk_level: hour % 3 === 0 ? ['R1', 'R4', 'R2'][hour % 9 / 3] : ['high', 'medium', 'low', 'none'][hour % 4], labels: hour % 3 === 0 ? null : ['ads,色情', 'ads', 'fraud,ads', null][hour % 4],
      account_id: 'whole-' + (hour % 5), tenant_id: hour % 4 < 2 ? 'tenant-a' : 'tenant-b', conversation_id: hour % 3 === 0 ? 'conv-whole' : null,
      link_evidence: hour % 3 === 0 ? {direction: 'output', message_id: 'msg-' + (hour % 2)} : null,
      raw: hour % 3 === 0 ? {source: 'realtime_guardrail', direction: 'output', input_attribution: 'model_output', content_source: 'model_output', request_id: 'req-whole'} : {source: 'provider_history'},
    });
  }
  return rows;
}
async function load(db: Database, days: number[]) {
  await truncate(db, tables);
  await markProjectorCurrent(db);
  await loadUserAuditFixture(db, [...fixtureRows(), ...days.flatMap(wholeDayRows)]);
  await projectAll(db);
  await buildHours(db, Infinity);
}
const usesTable = (statements: string[], table: string) => statements.some(text => text.includes(`business_archive.security_audit_${table}`));
const month = fixturePeriod(0, 30), week = fixturePeriod(8, 7), day3 = fixturePeriod(3, 1);

test('built hours and whole days are read from the tables and equal the direct read for every scope, period, filter, page and risk mode', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, [3, 4, 5]);
    const kinds = emptyKinds();
    for (const [name, scope] of Object.entries(fixtureScopes)) {
      for (const period of [month, week, day3, fixturePeriod(2, 3), fixturePeriod(20, 10), fixturePeriod(26, 9)]) {
        for (const f of [filter(), filter(1, 3), filter(2, 3), filter(1, 25, 'acct'), filter(1, 25, 'SHARED'), filter(1, 25, '', 'risk'), filter(1, 25, '', 'realtime'), filter(50, 5), filter(1, 1, 'nobody')])
          await assertReadsEqualDirect(db, scope, period, f, `scope ${name}`, kinds);
      }
    }
    assert.ok(kinds.withDays > 30 && kinds.withHours > 30 && kinds.mixed > 30, JSON.stringify(kinds));
    // The statements: whole days come from the day tables, the other hours from the hour tables, the overview from its table; the audit table is read only for Live hours.
    const {statements} = await capture(db, () => readAuditUsers(db, fixtureScopes.rootProfile, month, filter()));
    for (const table of ['user_days', 'user_hours', 'user_overview', 'user_label_days', 'user_unit_hours']) assert.ok(usesTable(statements, table), table + ' not read: ' + statements.length);
    assert.ok(statements.length <= 9, 'statements: ' + statements.length);
    // The users are grouped by hash, which needs more than the default work_mem for a large list: the read raises it for its own transaction only.
    assert.equal(statements.filter(text => text === "SET LOCAL work_mem='32MB'").length, 1);
  });
});

test('a range of more than 62 days (the active days of a user are kept in bitmap words of 62 days) equals the direct read, whole days and other hours, with Live hours in the middle', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    // Days on both sides of each word boundary of a range that starts 125 days before the fixture month (offsets 0, 61, 62, 123, 124 in it), before the fixture month.
    await load(db, [-125, -124, -64, -63, -62, -61, -2, -1]);
    const kinds = emptyKinds();
    const periods = [fixturePeriod(-125, 130), fixturePeriod(-125, 90), fixturePeriod(-100, 75), fixturePeriod(-64, 3), fixturePeriod(-63, 63), fixturePeriod(-62, 1), fixturePeriod(0, 30)];
    const check = async (where: string) => {
      for (const scope of [fixtureScopes.root, fixtureScopes.rootProfile, fixtureScopes.tenantA, fixtureScopes.tenantBProfile])
        for (const period of periods) for (const f of [filter(), filter(1, 3), filter(1, 25, '', 'risk'), filter(1, 25, '', 'realtime'), filter(2, 2, 'whole')])
          await assertReadsEqualDirect(db, scope, period, f, `${where} scope ${scope.tenant_id ?? 'root'}`, kinds);
    };
    await check('built');
    // A built hour that changes after the build is Live and splits a whole day in the middle of the range.
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='high',labels='fraud' WHERE id=$1`, ['whole--62-05']);
    await projectAll(db);
    await check('dirty');
    assert.ok(kinds.withDays > 20 && kinds.withHours > 20 && kinds.withLive > 20 && kinds.mixed > 20 && kinds.users > 500, JSON.stringify(kinds));
  });
});
test('hours that are dirty, queued, out of date or not built are read from the audit table, and a stale projection reads everything from it', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, [3, 4]);
    const scopes = [fixtureScopes.root, fixtureScopes.tenantAProfile, fixtureScopes.tenantB];
    const check = async (where: string) => { for (const scope of scopes) for (const period of [month, week, day3, fixturePeriod(4, 1)]) for (const f of [filter(), filter(1, 4, '', 'risk')]) await assertReadsEqualDirect(db, scope, period, f, where); };
    await check('built');
    // A change after the build: the record is queued until projected, then the hour is dirty until rebuilt.
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='high',labels='fraud' WHERE id=$1`, ['whole-3-05']);
    await check('queued');
    await projectAll(db);
    await check('dirty');
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET users_rollup_version=0 WHERE hour=$1::timestamptz`, [at(4, 7, 0)]);
    await check('user version');
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET rollup_version=0 WHERE hour=$1::timestamptz`, [at(4, 9, 0)]);
    await check('dashboard version');
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET projector_version=0 WHERE hour=$1::timestamptz`, [at(4, 11, 0)]);
    await check('projector marker');
    await db.query('DELETE FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1::timestamptz', [at(3, 2, 0)]);
    await check('unbuilt');
    await buildHours(db, Infinity);
    await check('rebuilt');
    // Retention: the deletes mark their hours; until rebuilt they are Live.
    await db.transaction(async client => {
      await client.query(`SELECT set_config('xyuno.retention','on',true)`);
      await client.query(`DELETE FROM business_archive.security_audit_records WHERE id=ANY($1::text[])`, [['whole-3-10', 'whole-4-12', 'u-0007', 'u-0100']]);
    });
    await check('cleanup');
    for (const state of ['backfill covers', 'backfill misses', 'old'] as const) {
      await setProjectionState(db, state, month);
      await check(state);
    }
    // An old projector reads nothing from the tables.
    await setProjectionState(db, 'old', month);
    const {statements} = await capture(db, () => readAuditUsers(db, fixtureScopes.root, month, filter()));
    for (const table of ['user_days', 'user_hours', 'user_overview', 'user_label_days', 'user_unit_hours']) assert.ok(!usesTable(statements, table), table + ' read');
  });
});

test('the hours of the present are Live: records of the last two hours and of the current Beijing day are read from the audit table', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await truncate(db, tables);
    await markProjectorCurrent(db);
    const now = Date.now(), beijingToday = Math.floor((now + 8 * hourMs) / dayMs) * dayMs - 8 * hourMs;
    const rows: AuditRecordRow[] = [];
    for (const [index, minutes] of [1, 30, 61, 90, 150, 600, 1500, 2900, 4400].entries()) rows.push({
      id: 'now-' + index, detection_request_id: 'det-now-' + index, service_code: auditInputServices[0], bailian_request_id: null, data_id: null, provider_account_id: null,
      request_time: new Date(now - minutes * 60000).toISOString(), risk_level: ['high', 'R1', 'medium'][index % 3], labels: 'ads,fraud', suggestion: null, content: null, scan_result: null,
      raw: index % 2 ? {source: 'realtime_guardrail', direction: 'input', input_attribution: 'current_user', content_source: 'current_user', request_id: 'req-' + (index % 3)} : {source: 'provider_history'},
      account_id: 'now-' + (index % 3), tenant_id: 'tenant-a', card_id: null, conversation_id: null, link_evidence: index % 2 ? {direction: 'input'} : null, reconciled_to: null,
    });
    const {insertAuditRecords} = await import('./generators/audit-records.js');
    await insertAuditRecords(db, rows);
    await db.query('UPDATE business_archive.security_audit_settings SET start_at=$1::timestamptz,watermark=$2::timestamptz WHERE singleton', [new Date(beijingToday - 9 * dayMs).toISOString(), new Date(now).toISOString()]);
    await projectAll(db);
    // Build what the builder is willing to build now (hours that ended two minutes ago).
    const {PgDashboardRollupStore} = await import('../../src/data/security-audit/dashboard-rollup-store.js');
    const store = new PgDashboardRollupStore(db);
    while ((await store.buildNext(new Date())).outcome === 'built');
    const period = {...fixturePeriod(0, 1), start_at: new Date(beijingToday - 2 * dayMs).toISOString(), end_at: new Date(beijingToday + dayMs).toISOString(), days: 3};
    for (const scope of [fixtureScopes.root, fixtureScopes.tenantAProfile]) for (const f of [filter(), filter(1, 2, '', 'realtime')]) await assertReadsEqualDirect(db, scope, period, f, 'present');
    const {statements} = await capture(db, () => readAuditUsers(db, fixtureScopes.root, period, filter()));
    assert.ok(usesTable(statements, 'records'), 'the audit table is not read');
    assert.ok(usesTable(statements, 'user_hours') || usesTable(statements, 'user_overview'), 'the tables are not read');
  });
});

test('AUDIT_USERS_FORCE_LEGACY and periods that are not whole Beijing days read the audit table directly', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, [3]);
    const tableNames = ['user_days', 'user_hours', 'user_overview', 'user_label_days', 'user_unit_hours'];
    const scope = fixtureScopes.rootProfile;
    // Forced: the response is the direct read's, and no pre-aggregated table is read, for the list and the export.
    const direct = await legacyReadAuditUsers(db, scope, month, filter());
    const forced = await capture(db, () => readAuditUsers(db, scope, month, filter(), undefined, true));
    assert.equal(JSON.stringify(forced.result), JSON.stringify(direct));
    for (const table of tableNames) assert.ok(!usesTable(forced.statements, table), table);
    assert.equal(forced.statements.length, (await capture(db, () => legacyReadAuditUsers(db, scope, month, filter()))).statements.length);
    const directExport = await legacyReadAuditUserExport(db, scope, month, filter(), 5000);
    const forcedExport = await capture(db, () => readAuditUserExport(db, scope, month, filter(), 5000, undefined, true));
    assert.equal(JSON.stringify(forcedExport.result), JSON.stringify(directExport));
    for (const table of tableNames) assert.ok(!usesTable(forcedExport.statements, table), table);
    // Not forced, the same call reads the tables.
    assert.ok(usesTable((await capture(db, () => readAuditUsers(db, scope, month, filter()))).statements, 'user_hours'));
    assert.ok(usesTable((await capture(db, () => readAuditUserExport(db, scope, month, filter(), 5000))).statements, 'user_hours'));
    // A period that does not start at Beijing midnight, one whose length is not its days and one that ends inside an hour.
    const odd = [
      {...month, start_at: new Date(Date.parse(month.start_at) + 1000).toISOString()},
      {...month, end_at: new Date(Date.parse(month.end_at) - 3600000).toISOString()},
      {...month, days: 29},
      {...week, start_at: new Date(Date.parse(week.start_at) + 30 * 60000).toISOString(), end_at: new Date(Date.parse(week.end_at) + 30 * 60000).toISOString()},
    ];
    for (const period of odd) {
      const read = await capture(db, () => readAuditUsers(db, scope, period, filter()));
      assert.equal(JSON.stringify(read.result), JSON.stringify(await legacyReadAuditUsers(db, scope, period, filter())));
      for (const table of tableNames) assert.ok(!usesTable(read.statements, table), table);
      const exported = await capture(db, () => readAuditUserExport(db, scope, period, filter(), 5000));
      assert.equal(JSON.stringify(exported.result), JSON.stringify(await legacyReadAuditUserExport(db, scope, period, filter(), 5000)));
      for (const table of tableNames) assert.ok(!usesTable(exported.statements, table), table);
    }
    assert.ok(PROJECTOR_VERSION > 0 && ROLLUP_VERSION > 0 && USER_ROLLUP_VERSION > 0 && everything.page === 1);
  });
});

test('tied counts, labels that compare equal and a user with more than five labels come out in the order of the direct read', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await load(db, [3]);
    // The fixture holds users with equal counts (tie-a, tie-b in three tenants) and a user with ten labels that tie in pairs; days of the fixture are Live or built.
    for (const period of [month, fixturePeriod(5, 7), fixturePeriod(10, 4)]) {
      for (const scope of Object.values(fixtureScopes)) {
        const fresh = await readAuditUsers(db, scope, period, filter(1, 100));
        const direct = await legacyReadAuditUsers(db, scope, period, filter(1, 100));
        assert.equal(JSON.stringify(fresh.items), JSON.stringify(direct.items));
      }
    }
    // Rebuild only part of the hours so that labels of one user come from day tables, hour tables and Live records.
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET users_rollup_version=0 WHERE hour>=$1::timestamptz AND hour<$2::timestamptz AND extract(hour from hour) % 5 = 0`, [at(5, 0, 0), at(9, 0, 0)]);
    for (const scope of Object.values(fixtureScopes)) await assertReadsEqualDirect(db, scope, fixturePeriod(4, 6), filter(1, 100), 'labels from three sources');
  });
});
