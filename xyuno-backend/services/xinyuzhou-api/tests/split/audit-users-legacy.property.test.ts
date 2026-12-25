import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {legacyReadAuditUserExport, legacyReadAuditUsers} from '../../src/data/security-audit/users.js';
import {auditRecordTables, insertAuditRecords} from './generators/audit-records.js';
import {emptyFeatures, userAuditCoverage, userAuditFeatures, userAuditPeriod, userAuditScenario, type UserAuditScenario} from './generators/audit-users.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';
// The user audit generator (tests/split/generators/audit-users.ts) and what the direct read (the legacy implementation) guarantees on its data.
// The generator produces both sides of the five differences between the user audit and the dashboard (design section 2) and the cases of design
// section 6.1; the equivalence of the pre-aggregated paths (U5, U6) will be checked on the same scenarios against this implementation.
test('the generated scenarios contain every case the user audit has to get right', async () => {
  const features = emptyFeatures();
  for (const s of await fc.sample(userAuditScenario, {numRuns: 300, seed: 20261226})) userAuditFeatures(s, features);
  for (const [name, count] of Object.entries(features)) assert.ok(count >= 20, `${name} occurs ${count} times: ${JSON.stringify(features)}`);
});
async function load(db: Database, s: UserAuditScenario) {
  await truncate(db, auditRecordTables);
  await insertAuditRecords(db, s.rows);
  const coverage = userAuditCoverage(s);
  await db.query('UPDATE business_archive.security_audit_settings SET start_at=$1::timestamptz,watermark=$2::timestamptz WHERE singleton', [coverage.start_at, coverage.watermark]);
}
const everything = {page: 1, page_size: 1000, q: '', risk: 'all' as const};
test('the direct read agrees with itself: pages are slices of the full list, totals add up and the export is the full list', {timeout: 3_000_000}, async t => {
  await withCaseDatabase(async db => {
    const seen = {users: 0, withLabels: 0, withUnlinked: 0, realtimeHits: 0, paged: 0};
    await fc.assert(fc.asyncProperty(userAuditScenario, async s => {
      await load(db, s);
      const period = userAuditPeriod(s);
      const full = await legacyReadAuditUsers(db, s.scope, period, {...everything, q: s.filter.q, risk: s.filter.risk});
      const page = await legacyReadAuditUsers(db, s.scope, period, s.filter);
      assert.equal(page.total, full.total);
      const from = (s.filter.page - 1) * s.filter.page_size;
      assert.deepStrictEqual(page.items, full.items.slice(from, from + s.filter.page_size));
      // Everything else of the response does not depend on the page, the search or the risk mode.
      const {items: _a, total: _b, page: _c, page_size: _d, ...pageRest} = page, {items: _e, total: _f, page: _g, page_size: _h, ...fullRest} = full;
      assert.deepStrictEqual(pageRest, fullRest);
      const all = await legacyReadAuditUsers(db, s.scope, period, everything);
      const sum = (key: 'record_count' | 'risk_count' | 'cloud_record_count') => all.items.reduce((total, item) => total + item[key], 0);
      assert.equal(all.total, all.items.length);
      assert.equal(sum('record_count'), all.summary.linked_count);
      assert.equal(sum('risk_count'), all.summary.linked_risk_count);
      assert.equal(sum('cloud_record_count'), all.summary.linked_cloud_record_count);
      assert.equal(all.summary.linked_count + all.summary.unlinked_count, all.summary.record_count);
      assert.equal(all.summary.participant_count, all.items.length);
      assert.equal(all.overall_trend.reduce((total, point) => total + (point.total ?? 0), 0), all.summary.record_count);
      assert.equal(all.summary_trend.reduce((total, point) => total + (point.record_count ?? 0), 0), all.summary.record_count);
      if (!s.scope.superadmin) assert.equal(all.summary.unlinked_count, 0);
      for (const item of all.items) assert.equal('realtime_hit_count' in item, s.scope.include_risk_profile === true);
      const exported = await legacyReadAuditUserExport(db, s.scope, period, {...everything, q: s.filter.q, risk: s.filter.risk}, 5000);
      assert.equal(exported.total, full.total);
      assert.deepStrictEqual(exported.items, full.items.map(({top_labels: _labels, ...item}) => item));
      const limited = await legacyReadAuditUserExport(db, s.scope, period, everything, Math.max(0, all.total - 1));
      assert.deepStrictEqual(limited, all.total ? {items: [], total: all.total} : {items: [], total: 0});
      seen.users += all.items.length;
      if (all.items.some(item => item.top_labels.length)) seen.withLabels++;
      if (all.summary.unlinked_count > 0) seen.withUnlinked++;
      if (all.items.some(item => (item.realtime_hit_count ?? 0) > 0)) seen.realtimeHits++;
      if (page.items.length) seen.paged++;
    }), propertyRuns);
    t.diagnostic('coverage ' + JSON.stringify(seen));
    assert.ok(seen.users > 100 && seen.withLabels > 10 && seen.withUnlinked > 10 && seen.realtimeHits > 5 && seen.paged > 20, 'properties ran on too little data: ' + JSON.stringify(seen));
  });
});
