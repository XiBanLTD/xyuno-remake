import assert from 'node:assert/strict';
import test from 'node:test';
import {indexFromRanges, MAX_LIVE_RANGE_BRANCHES} from '../../src/data/security-audit/dashboard-records.js';
import type {HourRanges} from '../../src/data/security-audit/dashboard-rollup-summary.js';
import {withCaseDatabase} from './helpers/property.js';
// capacity-remediation 17.11: the Live_Hour read of the summary must be one index range scan per range, whatever the size of the table.
const table = 'business_archive.security_audit_dashboard_index';
const collector = () => {
  const args: unknown[] = [];
  return {args, param: (value: unknown, type = 'text') => { args.push(value); return `$${args.length}::${type}`; }};
};
/** The form used before: the ranges as rows of unnest() joined to the index on the bounds. The rows it selects are the reference. */
const unnestForm = (from: string, to: string) => `FROM unnest(${from},${to}) AS lv(lo,hi) JOIN ${table} i ON i.request_time>=lv.lo AND i.request_time<lv.hi
  JOIN business_archive.security_audit_records r ON r.id=i.record_id AND r.dashboard_revision=i.revision`;
const hour = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 3600000).toISOString();
const ranges = (pairs: [number, number][]): HourRanges => ({lo: pairs.map(pair => hour(pair[0])), hi: pairs.map(pair => hour(pair[1]))});
test('indexFromRanges is a UNION ALL with its own pair of parameters per range, and a branch without rows when there is no range', () => {
  const some = collector();
  const text = indexFromRanges(ranges([[0, 2], [5, 6], [9, 12]]), some.param);
  assert.equal(text.match(/UNION ALL/g)?.length, 2);
  assert.deepEqual(some.args, [hour(0), hour(2), hour(5), hour(6), hour(9), hour(12)]);
  for (let n = 1; n <= 6; n++) assert.ok(text.includes(`$${n}::timestamptz`));
  assert.doesNotMatch(text, /unnest/);
  const none = collector();
  assert.match(indexFromRanges({lo: [], hi: []}, none.param), /WHERE false\) i JOIN/);
  assert.deepEqual(none.args, []);
});
test('a 30-day period (at most 360 ranges) and the limit itself stay UNION ALL; beyond the limit the ranges are two array parameters', () => {
  for (const count of [360, MAX_LIVE_RANGE_BRANCHES]) {
    const form = collector();
    const text = indexFromRanges(ranges(Array.from({length: count}, (_, k) => [2 * k, 2 * k + 1] as [number, number])), form.param);
    assert.equal(text.match(/UNION ALL/g)?.length, count - 1);
    assert.equal(form.args.length, 2 * count);
    assert.doesNotMatch(text, /unnest/);
  }
  const live = ranges(Array.from({length: MAX_LIVE_RANGE_BRANCHES + 1}, (_, k) => [2 * k, 2 * k + 1] as [number, number]));
  const over = collector();
  const text = indexFromRanges(live, over.param);
  assert.doesNotMatch(text, /UNION ALL/);
  assert.match(text, /unnest\(\$1::timestamptz\[\],\$2::timestamptz\[\]\)/);
  assert.deepEqual(over.args, [live.lo, live.hi]);
});
test('the rows of indexFromRanges equal the rows of the unnest form for no, one and several ranges, and the revision join still drops stale rows', async () => {
  await withCaseDatabase(async db => {
    // 600 records, one per 10 minutes from hour 0 to hour 100; a fifth hidden, every seventh with an index revision that no longer matches.
    await db.transaction(async client => {
      await client.query('SET LOCAL session_replication_role=replica');
      await client.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
        SELECT 'r'||g,'d'||g,'chat_detection',$1::timestamptz+g*interval '10 minutes','R1',NULL,'pass','x','{}','{}'::jsonb,'a','t' FROM generate_series(0,599) g`, [hour(0)]);
      await client.query(`INSERT INTO ${table}(record_id,revision,projector_version,request_time,visible,r4,source,manual,work,status_detected,match_model_id,match_model_version,match_policy_ref,match_policy_version,
          service_code,risk,technical,dims_present,dims_risk,labels,categories,dim_labels,dim_categories,invalid_scan_result,linked,card_context,conversation,with_content)
        SELECT r.id,CASE WHEN substr(r.id,2)::int%7=0 THEN r.dashboard_revision+1 ELSE r.dashboard_revision END,1,r.request_time,substr(r.id,2)::int%5<>0,false,'cloud',false,false,true,'','','','',
          'chat_detection',true,'ok',ARRAY[]::text[],ARRAY[]::text[],ARRAY[]::text[],ARRAY[]::text[],'{}','{}',false,false,false,false,true
        FROM business_archive.security_audit_records r`);
    });
    await db.query('ANALYZE');
    const ids = async (from: string) => (await db.query<{id: string}>(`SELECT i.record_id AS id ${from} WHERE i.visible ORDER BY i.record_id`, args)).rows.map(row => row.id);
    let args: unknown[] = [];
    // every other hour of 30 days: the most ranges a 30-day period can have; every other hour of 43 days: past the limit, the array form
    const alternating = (count: number): [number, number][] => Array.from({length: count}, (_, k) => [2 * k, 2 * k + 1]);
    for (const set of [[], [[3, 4]], [[0, 1], [10, 12], [99, 101]], [[1, 100]], [[50, 50]], alternating(360), alternating(MAX_LIVE_RANGE_BRANCHES), alternating(MAX_LIVE_RANGE_BRANCHES + 1)] as [number, number][][]) {
      const live = ranges(set);
      const form = collector();
      const text = indexFromRanges(live, form.param);
      args = form.args;
      const actual = await ids(text);
      args = [live.lo, live.hi];
      const expected = await ids(unnestForm('$1::timestamptz[]', '$2::timestamptz[]'));
      assert.deepEqual(actual, expected, `${set.length} ranges ${JSON.stringify(set.slice(0, 5))}`);
      assert.equal(actual.length, expectedCount(set), `${set.length} ranges`);
    }
  });
});
/** Records g (0..599, six per hour) in the ranges that stay: visible (g%5<>0) and with a current revision (g%7<>0). */
function expectedCount(set: [number, number][]) {
  let count = 0;
  for (const [lo, hi] of set) for (let record = lo * 6; record < Math.min(hi * 6, 600); record++) if (record % 5 !== 0 && record % 7 !== 0) count++;
  return count;
}
test('the planner reads two one-hour ranges of a large index through security_audit_dashboard_index_time and finds the records by primary key', async () => {
  await withCaseDatabase(async db => {
    await db.transaction(async client => {
      await client.query('SET LOCAL session_replication_role=replica');
      await client.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
        SELECT 'r'||g,'d'||g,'chat_detection',$1::timestamptz+g*interval '36 seconds','R1',NULL,'pass','x','{}','{}'::jsonb,'a','t' FROM generate_series(0,99999) g`, [hour(0)]);
      await client.query(`INSERT INTO ${table}(record_id,revision,projector_version,request_time,visible,r4,source,manual,work,status_detected,match_model_id,match_model_version,match_policy_ref,match_policy_version,
          service_code,risk,technical,dims_present,dims_risk,labels,categories,dim_labels,dim_categories,invalid_scan_result,linked,card_context,conversation,with_content)
        SELECT r.id,r.dashboard_revision,1,r.request_time,true,false,'cloud',false,false,true,'','','','',
          'chat_detection',true,'ok',ARRAY[]::text[],ARRAY[]::text[],ARRAY[]::text[],ARRAY[]::text[],'{}','{}',false,false,false,false,true
        FROM business_archive.security_audit_records r`);
    });
    await db.query('ANALYZE');
    const form = collector();
    // The conditions of the summary that follow the FROM: visibility among them, which the partial index requires.
    const text = indexFromRanges(ranges([[100, 101], [900, 901]]), form.param);
    const plan = JSON.stringify((await db.query<{'QUERY PLAN': unknown}>(
      `EXPLAIN (FORMAT JSON) SELECT i.record_id ${text} WHERE i.visible AND NOT i.r4 AND i.projector_version=1`, form.args)).rows[0]['QUERY PLAN']);
    assert.match(plan, /"Index Name":\s*"security_audit_dashboard_index_time"/);
    assert.match(plan, /"Index Name":\s*"security_audit_records_pkey"/);
    assert.doesNotMatch(plan, /"Node Type":\s*"Seq Scan"/);
  });
});
