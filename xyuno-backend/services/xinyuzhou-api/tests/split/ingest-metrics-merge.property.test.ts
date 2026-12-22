import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {PgIngestMetricsStore} from '../../src/data/ingest/ingest-metrics.js';
import {IngestMetrics} from '../../src/business/ingest/ingest-metrics.js';
import {parseMetricItem, type MetricValueChange} from '../../src/shared/ingest-metrics.js';
import type {IngestMetricsStore, MetricOutcome} from '../../src/business/ports/ingest-metrics.js';
import {insertMetricRows, metricBatch, metricNode, metricRows, storedMetricRows} from './generators/ingest-metrics.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';

/** The pre-change receive: parse each item, then write its values one by one with `apply`. */
async function reference(store: IngestMetricsStore, items: unknown[], node: string, dryRun: boolean) {
  const results = [];
  for (const [index, item] of items.entries()) {
    const parsed = parseMetricItem(item, node);
    if (!parsed.ok) { results.push({index, result: 'rejected', reason: parsed.reason, ...(parsed.field ? {field: parsed.field} : {})}); continue; }
    if (dryRun) { results.push({index, result: 'accepted'}); continue; }
    const outcomes: MetricOutcome[] = [];
    for (const value of parsed.values) outcomes.push(await store.apply(value));
    results.push({index, result: outcomes.includes('accepted') ? 'accepted' : outcomes.includes('duplicate') ? 'duplicate' : 'stale'});
  }
  return results;
}

const keyOf = (v: MetricValueChange) => JSON.stringify([v.metric, v.metric_version, v.tenant_id, v.grain, v.period_start.getTime(), v.node_id]);

// Feature: capacity-remediation, Property 10: 指标合并写入与逐条写入等价
test('IngestMetrics.receive returns the same results and leaves the same metric_values as the per-value reference', async () => {
  await withCaseDatabase(async db => {
    const store = new PgIngestMetricsStore(db);
    // Counts how the merged side wrote, to prove both the merged path and the duplicate-key path were exercised.
    const seen = {runs: 0, merged: 0, perValue: 0, duplicateKeys: 0, accepted: 0, duplicate: 0, stale: 0, rejected: 0, dry: 0, storedRows: 0};
    await fc.assert(fc.asyncProperty(storedMetricRows, metricBatch, metricNode, fc.boolean(), async (initial, items, node, dryRun) => {
      await truncate(db, ['metric_values']);
      await insertMetricRows(db, initial);
      const expected = await reference(store, items, node, dryRun);
      const expectedRows = await metricRows(db);

      await truncate(db, ['metric_values']);
      await insertMetricRows(db, initial);
      let merged = 0, single = 0;
      const spy: IngestMetricsStore = Object.create(store, {
        apply: {value: (v: MetricValueChange) => { single++; return store.apply(v); }},
        applyMany: {value: (v: MetricValueChange[]) => { merged++; return store.applyMany(v); }},
      });
      const actual = await new IngestMetrics(spy).receive(items, node, dryRun);
      const actualRows = await metricRows(db);

      assert.deepEqual(actual, expected);
      assert.deepEqual(actualRows, expectedRows);

      const values = items.flatMap(item => { const parsed = parseMetricItem(item, node); return parsed.ok ? parsed.values : []; });
      const hasDuplicateKey = new Set(values.map(keyOf)).size !== values.length;
      if (dryRun || !values.length) assert.equal(merged + single, 0, 'nothing to write');
      else if (hasDuplicateKey) assert.deepEqual([merged, single], [0, values.length], 'repeated keys use the per-value path');
      else assert.deepEqual([merged, single], [1, 0], 'distinct keys use one merged write');

      seen.runs++; seen.merged += merged; seen.perValue += single; seen.storedRows += initial.length;
      if (!dryRun && hasDuplicateKey) seen.duplicateKeys++;
      if (dryRun) seen.dry++;
      for (const {result} of actual) seen[result as 'accepted' | 'duplicate' | 'stale' | 'rejected']++;
    }), propertyRuns);
    if (propertyRuns.numRuns >= 50) {
      for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `generator never produced: ${name} (${JSON.stringify(seen)})`);
    }
  });
});
