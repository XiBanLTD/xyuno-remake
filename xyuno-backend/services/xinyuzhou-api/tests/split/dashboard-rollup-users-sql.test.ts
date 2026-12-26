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
// Several ranges: each range is a branch of a UNION ALL with its own pair of parameters (the planner estimates a range from the values it is planned with, and with
// the ranges as the rows of an unnest joined to the table it may read the whole table once per range); above MAX_LIVE_RANGE_BRANCHES ranges the two arrays are used.
const hourRanges = (list: [number, number][]): HourRanges => ({lo: list.map(([lo]) => iso(lo)), hi: list.map(([, hi]) => iso(hi))});
const dayOf = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
const dayRanges = (list: [number, number][]): DayRanges => ({lo: list.map(([lo]) => dayOf(lo)), hi: list.map(([, hi]) => dayOf(hi))});
const DAYS = 640, scopeAll = {superadmin: true, include_risk_profile: true};
async function seedDays(db: import('../../src/data/database.js').Database) {
  await db.query(`INSERT INTO business_archive.security_audit_dashboard_user_days(day,tenant_id,account_id,r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version,views)
    SELECT $1::date+d,'t'||((d*20+k)%${ACCOUNTS}%4),'a'||((d*20+k)%${ACCOUNTS}),(d+k)%11=0,CASE k%3 WHEN 0 THEN 'cloud' ELSE 'realtime' END,'m'||(k%2),'v1','p'||(k%2),'1',((d*31+k*17)%16777215)+1
    FROM generate_series(0,${DAYS - 1}) d,generate_series(0,19) k`, [dayOf(0)]);
  await db.query('ANALYZE business_archive.security_audit_dashboard_user_days');
}
/** The users of the rows whose column lies in one of the ranges, by an EXISTS over the unnested ranges (a form the statement under test does not use). */
const expectedUsers = async (db: import('../../src/data/database.js').Database, table: string, column: string, type: string, lo: string[], hi: string[]) =>
  (await db.query<{u: string}>(
    `SELECT DISTINCT tenant_id||'/'||account_id AS u FROM business_archive.${table} t
     WHERE EXISTS (SELECT 1 FROM unnest($1::${type}[],$2::${type}[]) AS a(lo,hi) WHERE t.${column}>=a.lo AND t.${column}<a.hi) AND (views & $3)<>0 ORDER BY 1`,
    [lo, hi, rollupViewMask('all', 'all')])).rows.map(row => row.u);
test('several hour ranges read the users of exactly those hours: one-hour range, adjacent ranges and half-open bounds', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    const cases: [number, number][][] = [
      [[0, 10], [200, 300]],
      [[0, 10], [10, 11], [50, 51], [200, 300]],
      [[5, 6], [7, 8], [9, 10]],
      [[0, 1], [HOURS - 1, HOURS]],
    ];
    for (const list of cases) {
      const hourly = hourRanges(list), args: unknown[] = [];
      const text = rollupUsersSql(scopeAll, {}, 'all', 'all', hourly, noDays, args);
      assert.equal(text.match(/FROM business_archive\.security_audit_dashboard_rollup_users WHERE hour>=/g)?.length, list.length, `one branch per range ${JSON.stringify(list)}`);
      assert.doesNotMatch(text, /unnest/);
      const expected = await expectedUsers(db, 'security_audit_dashboard_rollup_users', 'hour', 'timestamptz', hourly.lo, hourly.hi);
      assert.ok(expected.length > 10, 'the reference has users');
      assert.deepStrictEqual(await usersOf(db, text, args), expected, JSON.stringify(list));
    }
  });
});
test('several day ranges read the users of exactly those days', async () => {
  await withCaseDatabase(async db => {
    await seedDays(db);
    const cases: [number, number][][] = [
      [[2, 5], [20, 30]],
      [[2, 5], [5, 6], [10, 11], [20, 30]],
      [[0, 1], [DAYS - 1, DAYS]],
    ];
    for (const list of cases) {
      const days = dayRanges(list), args: unknown[] = [];
      const text = rollupUsersSql(scopeAll, {}, 'all', 'all', {lo: [], hi: []}, days, args);
      assert.equal(text.match(/FROM business_archive\.security_audit_dashboard_user_days WHERE day>=/g)?.length, list.length, `one branch per range ${JSON.stringify(list)}`);
      assert.doesNotMatch(text, /unnest/);
      const expected = await expectedUsers(db, 'security_audit_dashboard_user_days', 'day', 'date', days.lo, days.hi);
      assert.ok(expected.length > 10, 'the reference has users');
      assert.deepStrictEqual(await usersOf(db, text, args), expected, JSON.stringify(list));
    }
  });
});
test('hour ranges and day ranges together are one list of distinct users', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    await seedDays(db);
    const hourly = hourRanges([[0, 10], [50, 51], [200, 300]]), days = dayRanges([[2, 5], [10, 12]]), args: unknown[] = [];
    const text = rollupUsersSql(scopeAll, {}, 'all', 'all', hourly, days, args);
    const expected = [...new Set([
      ...await expectedUsers(db, 'security_audit_dashboard_rollup_users', 'hour', 'timestamptz', hourly.lo, hourly.hi),
      ...await expectedUsers(db, 'security_audit_dashboard_user_days', 'day', 'date', days.lo, days.hi)])].sort();
    assert.deepStrictEqual(await usersOf(db, text, args), expected);
  });
});
test('above 512 ranges the ranges are passed as two arrays and read the same users', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    await seedDays(db);
    const count = 600;
    // Hours 0..599 one hour each; days 0..599 one day each (a day table of 640 days).
    const hourly = hourRanges(Array.from({length: count}, (_, h) => [h, h + 1] as [number, number]));
    const days = dayRanges(Array.from({length: count}, (_, d) => [d, d + 1] as [number, number]));
    for (const [h, d] of [[hourly, noDays], [{lo: [], hi: []}, days]] as [HourRanges, DayRanges][]) {
      const args: unknown[] = [], text = rollupUsersSql(scopeAll, {}, 'all', 'all', h, d, args);
      assert.match(text, /unnest\(\$\d+::(timestamptz|date)\[\],\$\d+::(timestamptz|date)\[\]\)/);
      assert.ok(args.length < 20, 'the parameters do not grow with the ranges');
      const table = h.lo.length ? ['security_audit_dashboard_rollup_users', 'hour', 'timestamptz'] : ['security_audit_dashboard_user_days', 'day', 'date'];
      const expected = await expectedUsers(db, table[0], table[1], table[2], h.lo.length ? h.lo : d.lo, h.lo.length ? h.hi : d.hi);
      assert.ok(expected.length > 10, 'the reference has users');
      assert.deepStrictEqual(await usersOf(db, text, args), expected, table[0]);
    }
    // 512 ranges is still the UNION ALL form, 513 the arrays.
    const edge = (n: number) => rollupUsersSql(scopeAll, {}, 'all', 'all', hourRanges(Array.from({length: n}, (_, h) => [h, h + 1] as [number, number])), noDays, []);
    assert.doesNotMatch(edge(512), /unnest/);
    assert.match(edge(513), /unnest/);
  });
});
