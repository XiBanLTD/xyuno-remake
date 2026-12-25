import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {assertUsableEqualsDirect, emptyCompared, someScopes, usableUserHours, type Compared} from './helpers/user-rollup-checks.js';
import {newCounts, run, scenario} from './helpers/user-rollup-scenario.js';
import {propertyRuns, withCaseDatabase} from './helpers/property.js';
// Feature: PG9 audit aggregation, U4: the pre-aggregation of the user audit equals the direct read
// After any sequence of inserts, updates (of every column the user audit reads, link_evidence included), retention cleanup, projection batches, builder
// runs and out-of-date user versions, every hour the user audit may read from the tables (current versions, no change-log row, no queued record in the
// hour), every whole Beijing day of such hours (from the hour rows and from the day tables) and the run of them equal what the direct read of the audit
// table (legacyReadAuditUsers) answers for the same window, for a superadmin, a tenant without and a tenant with the risk profile.
test('every hour, whole day and run the user audit may read from the tables equals the direct read, after any operation sequence', {timeout: 3_000_000}, async () => {
  await withCaseDatabase(async db => {
    const seen = newCounts(emptyCompared);
    await fc.assert(fc.asyncProperty(scenario, async s => {
      const check = async (where: string) => {
        const markers = Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours')).rows[0].n);
        const compared = await assertUsableEqualsDirect(db, someScopes, `${where} of ${JSON.stringify(s.ops)}`, emptyCompared(), {hours: 6, offset: s.checkAt});
        seen.unusableAtCheck += markers - (await usableUserHours(db)).length;
        for (const key of Object.keys(compared) as (keyof Compared)[]) seen.compared[key] += compared[key];
      };
      await run(db, s, seen, check);
      seen.runs++;
    }), propertyRuns);
    const report = JSON.stringify(seen);
    assert.ok(seen.inserted > 0 && seen.updated > 0 && seen.deleted > 0 && seen.projected > 0 && seen.built > 0 && seen.expired > 0, 'operations not exercised: ' + report);
    assert.ok(seen.compared.hours > 300 && seen.compared.days > 20 && seen.compared.windows > 30 && seen.compared.users > 500, 'compared too little: ' + report);
    assert.ok(seen.unusableAtCheck > 10, 'no hour was out of date at a check: ' + report);
  });
});
