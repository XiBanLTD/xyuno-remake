import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardRead, dashboardRange } from '../../src/business/product/dashboard.js';

test('historical realtime snapshots stay in the final hour of the selected window', async () => {
  const samples = ['10:50', '11:20', '11:55', '12:05'].map((time, index) => ({
    captured_at: '2026-01-05T' + time + ':00.000Z', logged_in_count: index + 1,
  }));
  const empty = async () => ({ rows: [] });
  const repository = {
    onlineSeries: async ([scope, start, end]) => {
      assert.equal(scope, 'tenant-a');
      return { rows: samples.filter(sample => Date.parse(sample.captured_at) >= +start && Date.parse(sample.captured_at) <= +end) };
    },
    taskStatuses: empty, latencies: empty, errors: empty,
  };
  const read = from => dashboardRead(repository, {
    actor: {role:'admin'}, tenant:'tenant-a',
    query: {view:'realtime', range:'custom', from, to:'2026-01-05T12:00:00.000Z'},
  });
  const long = await read('2026-01-04T12:00:00.000Z');
  assert.deepEqual(long.series.map(sample => sample.logged_in_count), [2,3]);
  const short = await read('2026-01-05T11:40:00.000Z');
  assert.deepEqual(short.series.map(sample => sample.logged_in_count), [3]);
  assert.equal(short.online.logged_in_count, 3);
});

import { readDashboardSnapshot } from '../../src/business/product/dashboard-snapshots.js';

test('legacy periods keep exact rolling windows and reuse snapshots with previous-period comparison', async () => {
  const cache = new Map();
  let reads = 0;
  const empty = async () => { reads++; return {rows:[]}; };
  const repository = new Proxy({}, {get:()=>empty});
  const key = spec => JSON.stringify(spec);
  const store = {
    read: async spec => cache.get(key(spec)) ?? null,
    lockCold: async spec => cache.get(key(spec)) ?? null,
    save: async (spec,payload) => { cache.set(key(spec),payload); },
    settings: async () => ({interval_minutes:15}),
  };
  for (const [range,days] of [['3d',3],['15d',15]]) {
    const window = dashboardRange({range});
    assert.equal(+window.to-+window.from,days*86400000);
    const query={view:'overview',range};
    const result=await readDashboardSnapshot(repository,store,{role:'admin'},'tenant-a',query);
    assert.equal(result.range,range);
    assert.ok(result.previous_period.kpis);
    assert.equal(Date.parse(result.period.to)-Date.parse(result.period.from),days*86400000);
    const calculated=reads;
    assert.deepEqual(await readDashboardSnapshot(repository,store,{role:'admin'},'tenant-a',query),result);
    assert.equal(reads,calculated,'warm snapshots avoid recalculation');
  }
});

test('custom windows keep inclusive Shanghai days and the legacy 92-day maximum', () => {
  const natural=dashboardRange({range:'custom',from:'2026-08-01',to:'2026-10-31'});
  assert.equal(+natural.to-+natural.from,92*86400000);
  assert.throws(()=>dashboardRange({range:'custom',from:'2026-08-01',to:'2026-11-01'}),{code:'range_too_large'});
  const instant=dashboardRange({range:'custom',from:'2026-08-01T00:00:00Z',to:'2026-11-01T00:00:00Z'});
  assert.equal(+instant.to-+instant.from,92*86400000);
  assert.throws(()=>dashboardRange({range:'custom',from:'2026-08-01T00:00:00Z',to:'2026-11-01T00:00:00.001Z'}),{code:'range_too_large'});
});
