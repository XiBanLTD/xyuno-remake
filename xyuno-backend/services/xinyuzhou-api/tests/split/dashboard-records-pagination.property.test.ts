import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import type {AuditDashboardFilter, AuditDashboardRecordFilter, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDashboardQuery, auditDataset, projectionStates, type AuditDataset} from './generators/audit-records.js';
import {applyMix, dashboardPeriod as period, densify, loadWithProjectionStates, narrowScope, projectionMix} from './helpers/dashboard-projection.js';
import {propertyRuns, withCaseDatabase} from './helpers/property.js';

const baseKeys = ['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const;
const baseOf = (filter: AuditDashboardRecordFilter): AuditDashboardFilter => Object.fromEntries(baseKeys.filter(key => filter[key] !== undefined).map(key => [key, filter[key]]));
const withoutBase = (filter: AuditDashboardRecordFilter): AuditDashboardRecordFilter => Object.fromEntries(Object.entries(filter).filter(([key]) => !(baseKeys as readonly string[]).includes(key))) as unknown as AuditDashboardRecordFilter;
/** Collapsing request_time to the hour makes many records tie, so the page order depends on the id tie-break. */
const collapseTimes = (dataset: AuditDataset): AuditDataset => ({...dataset, rows: dataset.rows.map(row => ({...row, request_time: row.request_time.slice(0, 13) + ':00:00.000Z'}))});

// Feature: capacity-remediation, Property 3: 分页完整且不重复
test('Property 3: walking the pages with the total cap on returns every matching id once, in request_time DESC, id DESC order', {timeout: 600_000}, async t => {
  await withCaseDatabase(async db => {
    const plain = new PgAuditStore(db);
    const seen = {
      runs: 0, rows: 0, walks: 0, pages: 0, hasNextPages: 0, emptyWalks: 0, multiPageWalks: 0, capped: 0, notCapped: 0, singleRowPages: 0, tied: 0, walkedIds: 0,
      projected: 0, unprojected: 0, stale_revision: 0, stale_version: 0, tenantBound: 0,
    };
    const arbitrary = fc.tuple(
      auditDataset({minLength: 30}).map(densify), projectionMix, fc.nat(), fc.boolean(), auditDashboardQuery,
      fc.integer({min: 1, max: 50}), fc.integer({min: 1, max: 20}), fc.integer({min: 1, max: 20}),
    );
    await fc.assert(fc.asyncProperty(arbitrary, async ([generated, mix, salt, collapse, {scope, filter}, cap, pageSize, widePageSize]) => {
      const dataset = applyMix(collapse ? collapseTimes(generated) : generated, mix, salt);
      await loadWithProjectionStates(db, dataset);
      const marks = Object.values(dataset.projection_states);
      for (const state of projectionStates) seen[state] += marks.filter(mark => mark === state).length;
      const store = new PgAuditStore(db, db, undefined, cap);

      // The generated filter without its base fields, the generated filter narrowed to its tenant, and the unfiltered list (the only one that reliably has many records).
      const queries: {scope: AuditScope; filter: AuditDashboardRecordFilter; size: number}[] = [{scope: {...scope}, filter: withoutBase(filter), size: pageSize}];
      const narrowed = narrowScope(scope, baseOf(filter));
      if (narrowed) queries.push({scope: narrowed, filter, size: pageSize});
      queries.push({scope: {...scope}, filter: {dimension: 'all', scenario: 'all', metric: 'total', page: 1, page_size: 1}, size: widePageSize});

      for (const {scope: queryScope, filter: query, size} of queries) {
        const where = JSON.stringify({scope: queryScope, filter: query, cap, size, collapse});
        const full = await plain.legacyDashboardRecords(queryScope, period, {...query, page: 1, page_size: 100000});
        const expected = full.items.map(item => item.id);
        assert.equal(new Set(expected).size, expected.length, 'reference has duplicate ids ' + where);
        full.items.forEach((item, position) => {
          if (position === 0) return;
          const before = full.items[position - 1];
          assert.ok(before.request_time > item.request_time || (before.request_time === item.request_time && before.id > item.id), 'reference order ' + where);
          if (before.request_time === item.request_time) seen.tied++;
        });

        const walked: string[] = [];
        let pages = 0;
        // total / size + 2 pages are enough for any correct walk; more means has_next never turns false.
        const pageLimit = Math.ceil(full.total / size) + 2;
        for (let page = 1; ; page++) {
          assert.ok(page <= pageLimit, `has_next stayed true after ${pageLimit} pages ${where}`);
          const {unprojected_count: _unprojected, ...result} = await store.dashboardRecords(queryScope, period, {...query, page, page_size: size});
          const offset = (page - 1) * size;
          assert.deepStrictEqual(result.items.map(item => item.id), expected.slice(offset, offset + size), `page ${page} ${where}`);
          // Only the total is capped, never the records of a page.
          assert.equal(result.total, Math.min(full.total, cap), `total on page ${page} ${where}`);
          assert.equal(result.total_capped, full.total > cap, `total_capped on page ${page} ${where}`);
          assert.equal(result.has_next, offset + size < full.total, `has_next on page ${page} ${where}`);
          walked.push(...result.items.map(item => item.id));
          pages++;
          if (result.items.length === 1) seen.singleRowPages++;
          if (!result.has_next) break;
          seen.hasNextPages++;
        }
        assert.deepStrictEqual(walked, expected, 'concatenated pages ' + where);
        assert.equal(new Set(walked).size, walked.length, 'duplicate ids ' + where);

        seen.walks++;
        seen.pages += pages;
        seen.walkedIds += walked.length;
        if (!expected.length) seen.emptyWalks++;
        if (pages > 1) seen.multiPageWalks++;
        if (full.total > cap) seen.capped++; else seen.notCapped++;
        if (!queryScope.superadmin) seen.tenantBound++;
      }
      seen.runs++;
      seen.rows += dataset.rows.length;
    }), propertyRuns);
    assert.equal(seen.runs, propertyRuns.numRuns);
    t.diagnostic(JSON.stringify(seen));
    // Guards against a vacuous pass: every projection state, capped and uncapped totals, empty and multi-page walks, ties on request_time.
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `no ${name} in the generated data: ${JSON.stringify(seen)}`);
  });
});
