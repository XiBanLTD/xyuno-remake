import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardRead } from '../../src/business/product/dashboard.js';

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
