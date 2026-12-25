import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {userAuditPeriod} from './generators/audit-users.js';
import {fixturePeriod} from './helpers/audit-users-fixture.js';
import {assertReadsEqualDirect, emptyKinds, everything, setProjectionState, type ProjectionState} from './helpers/audit-users-read-checks.js';
import {emptyCompared, someScopes} from './helpers/user-rollup-checks.js';
import {newCounts, run, scenario} from './helpers/user-rollup-scenario.js';
import {propertyRuns, withCaseDatabase} from './helpers/property.js';
// Feature: PG9 audit aggregation, U5 and U6: the user list and its export read from the pre-aggregation equal the direct read
// After any sequence of inserts, updates of every column the user audit reads, retention cleanup, projection batches, builder runs and out-of-date user
// versions (the scenario of the builder's property, helpers/user-rollup-scenario.ts), under every state of the dashboard projection, readAuditUsers and
// readAuditUserExport return what legacyReadAuditUsers and legacyReadAuditUserExport return: the same values, and the same JSON text (key order,
// number types). The reads cover whole days from the day tables, hours from the hour tables, Live hours (unbuilt, dirty, queued, out of date, within
// two minutes of the end), periods that start before the data or reach 14 days further back than the period, every permission scope, search, risk
// mode, sort, page and the limit of the export.
const states: ProjectionState[] = ['current', 'current', 'current', 'backfill covers', 'backfill misses', 'old'];
test('the list and the export read from the pre-aggregation equal the direct read, after any operation sequence and in any projection state', {timeout: 3_000_000}, async () => {
  await withCaseDatabase(async db => {
    const seen = newCounts(emptyCompared), kinds = emptyKinds(), byState = Object.fromEntries(states.map(state => [state, 0]));
    await fc.assert(fc.asyncProperty(scenario, async s => {
      const check = async (where: string) => {
        const base = userAuditPeriod(s.base), at = s.checkAt;
        const inner = fixturePeriod(s.base.startDay + at % s.base.days, 1 + at % Math.min(7, s.base.days - at % s.base.days));
        const filled = fixturePeriod(s.base.startDay + Math.max(0, s.fillDay) % s.base.days, 1);
        const periods = [base, inner, filled, fixturePeriod(s.base.startDay + 1 + at % 4, 1 + at % 9)];
        const scopes = [s.base.scope, Object.values(someScopes)[at % 3], Object.values(someScopes)[(at + 1) % 3]];
        for (const [position, period] of periods.entries()) {
          const state = states[(at + position) % states.length];
          await setProjectionState(db, state, period);
          byState[state]++;
          for (const scope of scopes) for (const filter of [s.base.filter, everything]) await assertReadsEqualDirect(db, scope, period, filter, `${where} (${state}) of ${JSON.stringify(s.ops)}`, kinds);
        }
        await setProjectionState(db, 'current', base);
      };
      await run(db, s, seen, check);
      seen.runs++;
    }), propertyRuns);
    const report = JSON.stringify({seen: {...seen, compared: undefined}, kinds, byState});
    assert.ok(seen.updated > 0 && seen.deleted > 0 && seen.built > 0 && seen.expired > 0, 'operations not exercised: ' + report);
    assert.ok(kinds.withDays > 100 && kinds.withHours > 100 && kinds.withLive > 100 && kinds.allLive > 100 && kinds.mixed > 100, 'reads did not use every kind of hour: ' + report);
    assert.ok(kinds.users > 1000 && kinds.pages > 300 && kinds.overLimit > 20, 'reads ran on too little data: ' + report);
  });
});
