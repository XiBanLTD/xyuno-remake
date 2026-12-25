import assert from 'node:assert/strict';
import test from 'node:test';
import {userAuditCsv} from '../../src/business/security-audit/csv.js';
import {legacyReadAuditUserExport, readAuditUserExport} from '../../src/data/security-audit/users.js';
import {auditInputServices} from '../../src/shared/security-audit-results.js';
import {capture} from './helpers/audit-users-read-checks.js';
import {dashboardTables, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {buildHours, rollupTables} from './helpers/dashboard-rollup-ops.js';
import {dayMs, filter, fixturePeriod, fixtureRows, fixtureScopes, fixtureStart, hourMs, loadUserAuditFixture} from './helpers/audit-users-fixture.js';
import {userRollupTables} from './helpers/user-rollup-schema.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
import type {AuditRecordRow} from './generators/audit-records.js';
// The user export over the pre-aggregation (PG9 design, 3.8, U6): the same items, the same total over the limit, and the same CSV bytes as the direct read,
// for every scope, period and filter, at the limit and one on each side of it, with built hours, whole days and Live hours.
const tables = [...dashboardTables, ...rollupTables, ...userRollupTables];
/** Every hour of Beijing days 3 and 4 holds a record, so that both days are built whole. */
const wholeDays: AuditRecordRow[] = [3, 4].flatMap(day => Array.from({length: 24}, (_, hour): AuditRecordRow => ({
  id: `export-${day}-${hour}`, detection_request_id: `det-export-${day}-${hour}`, service_code: auditInputServices[hour % auditInputServices.length], bailian_request_id: null, data_id: null,
  provider_account_id: null, request_time: new Date(fixtureStart + day * dayMs + hour * hourMs + 1800000).toISOString(), risk_level: ['high', 'R4', null, 'low'][hour % 4], labels: hour % 2 ? 'ads' : null,
  suggestion: null, content: null, scan_result: null, raw: hour % 3 ? {source: 'provider_history'} : {source: 'card_publication', status: 'rejected'}, account_id: 'export-' + (hour % 6),
  tenant_id: hour % 5 < 3 ? 'tenant-a' : 'tenant-b', card_id: null, conversation_id: null, link_evidence: null, reconciled_to: null,
})));
test('the export equals the direct export and gives the same CSV for every scope, period, filter and limit', {timeout: 600000}, async () => {
  await withCaseDatabase(async db => {
    await truncate(db, tables);
    await markProjectorCurrent(db);
    await loadUserAuditFixture(db, [...fixtureRows(), ...wholeDays]);
    await projectAll(db);
    await buildHours(db, Infinity);
    // Hours that are out of date or changed after the build are read from the audit table.
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET users_rollup_version=0 WHERE hour>=$1::timestamptz AND hour<$2::timestamptz AND extract(hour from hour)::int % 4 = 1`,
      [new Date(fixtureStart + 10 * dayMs).toISOString(), new Date(fixtureStart + 16 * dayMs).toISOString()]);
    let compared = 0, csvBytes = 0, overLimit = 0;
    for (const [name, scope] of Object.entries(fixtureScopes)) {
      for (const period of [fixturePeriod(0, 30), fixturePeriod(3, 1), fixturePeriod(2, 4), fixturePeriod(12, 7), fixturePeriod(27, 3)]) {
        for (const f of [filter(), filter(1, 25, 'acct'), filter(1, 25, 'SHARED'), filter(1, 25, '', 'risk'), filter(1, 25, '', 'realtime'), filter(1, 25, 'nobody')]) {
          const full = await legacyReadAuditUserExport(db, scope, period, f, 5000);
          for (const limit of [5000, full.total + 1, full.total, Math.max(0, full.total - 1), 0]) {
            const direct = await legacyReadAuditUserExport(db, scope, period, f, limit), fresh = await readAuditUserExport(db, scope, period, f, limit);
            const where = JSON.stringify({name, period: period.start_at, days: period.days, filter: f, limit});
            assert.deepStrictEqual(fresh, direct, where);
            assert.equal(JSON.stringify(fresh), JSON.stringify(direct), where);
            // The CSV is made from the items; the same items give the same bytes (the cell text of every column).
            assert.equal(userAuditCsv(fresh.items).csv, userAuditCsv(direct.items).csv, where);
            csvBytes += Buffer.byteLength(userAuditCsv(fresh.items).csv);
            if (direct.total > limit) { overLimit++; assert.deepStrictEqual(fresh.items, []); }
            compared++;
          }
        }
      }
    }
    assert.ok(compared > 500 && csvBytes > 100000 && overLimit > 50, JSON.stringify({compared, csvBytes, overLimit}));
    const {statements} = await capture(db, () => readAuditUserExport(db, fixtureScopes.rootProfile, fixturePeriod(0, 30), filter(), 5000));
    for (const table of ['user_days', 'user_hours', 'user_unit_hours']) assert.ok(statements.some(text => text.includes('business_archive.security_audit_' + table)), table);
    // The total and the rows come out of one grouping (the direct export groups the audit table twice).
    assert.equal(statements.filter(text => text.includes('ud AS NOT MATERIALIZED')).length, 1);
    assert.equal(statements.filter(text => text === "SET LOCAL work_mem='64MB'").length, 1);
  });
});
