import assert from 'node:assert/strict';
import test from 'node:test';
import {rollupUsersSql, type DayRanges, type HourRanges} from '../../src/data/security-audit/dashboard-rollup-summary.js';
import {rollupViewMask} from '../../src/data/security-audit/dashboard-rollup-format.js';
import {withCaseDatabase} from './helpers/property.js';
// capacity-remediation 17.11: the users of the available hours leave the database as a short list of distinct (tenant, account) pairs,
// grouped by a hash aggregate over the user rows; the rows are not sorted to be deduplicated by a UNION.
const hourMs = 3600000, start = Date.UTC(2026, 0, 1);
const iso = (n: number) => new Date(start + n * hourMs).toISOString();
const HOURS = 720, ACCOUNTS = 400;
const range = (lo: number, hi: number): HourRanges => ({lo: [iso(lo)], hi: [iso(hi)]});
const noDays: DayRanges = {lo: [], hi: []};
async function seed(db: import('../../src/data/database.js').Database) {
  await db.transaction(async client => {
    await client.query(`INSERT INTO business_archive.security_audit_dashboard_rollup_hours(hour,rollup_version,projector_version)
      SELECT $1::timestamptz+h*interval '1 hour',1,1 FROM generate_series(0,${HOURS - 1}) h`, [iso(0)]);
    // About 80 rows per hour: a user appears in several hours and in several cells; account a(g%ACCOUNTS) belongs to tenant t(g%4).
    await client.query(`INSERT INTO business_archive.security_audit_dashboard_rollup_users(hour,tenant_id,account_id,r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version,views)
      SELECT $1::timestamptz+h*interval '1 hour','t'||((h*80+k)%${ACCOUNTS}%4),'a'||((h*80+k)%${ACCOUNTS}),(h+k)%11=0,CASE k%3 WHEN 0 THEN 'cloud' ELSE 'realtime' END,'m'||(k%2),'v1','p'||(k%2),'1',((h*31+k*17)%16777215)+1
      FROM generate_series(0,${HOURS - 1}) h,generate_series(0,79) k`, [iso(0)]);
  });
  await db.query('ANALYZE business_archive.security_audit_dashboard_rollup_users');
}
const usersOf = async (db: import('../../src/data/database.js').Database, text: string, args: unknown[]) =>
  (await db.query<{tenant_id: string; account_id: string}>(text, args)).rows.map(row => row.tenant_id + '/' + row.account_id).sort();
test('rollupUsersSql returns each user once, with the same users as a plain DISTINCT over the rows', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    for (const [dimension, scenario, scope, filter, lo, hi] of [
      ['all', 'all', {superadmin: true, include_risk_profile: true}, {}, 0, HOURS],
      ['all', 'input', {superadmin: true, include_risk_profile: false}, {}, 30, 500],
      ['contentModeration', 'card', {superadmin: false, tenant_id: 't1', include_risk_profile: true}, {}, 0, 200],
      ['all', 'all', {superadmin: true, include_risk_profile: true}, {audit_source: 'cloud', model_id: 'm1'}, 100, 400],
    ] as const) {
      const args: unknown[] = [];
      const text = rollupUsersSql(scope, filter, dimension, scenario, range(lo, hi), noDays, args);
      const actual = await usersOf(db, text, args);
      const mask = rollupViewMask(dimension, scenario);
      const expected = (await db.query<{u: string}>(
        `SELECT DISTINCT tenant_id||'/'||account_id AS u FROM business_archive.security_audit_dashboard_rollup_users
         WHERE hour>=$1::timestamptz AND hour<$2::timestamptz AND (views & $3)<>0 AND ($4 OR NOT r4) AND ($5 OR tenant_id=$6)
          AND ($7::text IS NULL OR source=$7) AND ($8::text IS NULL OR match_model_id=$8) ORDER BY 1`,
        [iso(lo), iso(hi), mask, scope.include_risk_profile, scope.superadmin, (scope as {tenant_id?: string}).tenant_id ?? null,
          (filter as {audit_source?: string}).audit_source ?? null, (filter as {model_id?: string}).model_id ?? null])).rows.map(row => row.u);
      assert.ok(expected.length > 20, `${dimension}/${scenario}: the reference has users`);
      assert.deepEqual(actual, expected, `${dimension}/${scenario} ${lo}-${hi}`);
      assert.equal(new Set(actual).size, actual.length);
    }
  });
});
test('the planner groups the user rows with a hash aggregate and sorts none of them', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    const args: unknown[] = [];
    const text = rollupUsersSql({superadmin: true, include_risk_profile: true}, {}, 'all', 'all', range(0, HOURS), noDays, args);
    // work_mem as small as the default: the plan must not depend on a larger sort memory.
    const plan = await db.transaction(async client => {
      await client.query("SET LOCAL work_mem='4MB'");
      await client.query('SET LOCAL max_parallel_workers_per_gather=0');
      return JSON.stringify((await client.query<{'QUERY PLAN': unknown}>(`EXPLAIN (FORMAT JSON) SELECT count(*) FROM (${text}) x`, args)).rows[0]['QUERY PLAN']);
    });
    assert.match(plan, /"Node Type":\s*"Aggregate"[^]*"Strategy":\s*"Hashed"/);
    assert.doesNotMatch(plan, /"Node Type":\s*"Sort"/);
    assert.doesNotMatch(plan, /"Node Type":\s*"Unique"/);
  });
});
