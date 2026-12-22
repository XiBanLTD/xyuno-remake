import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {PgRetentionStore} from '../../src/data/security-audit/retention-store.js';
import {RetentionJob} from '../../src/business/security-audit/retention.js';
import {
  retentionAuditDays, retentionDataset, retentionNow, retentionRequestDays, retentionTables, seedRetention,
} from './generators/retention.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';
// Every column of every row, in a fixed order; the scope jsonb is compared as text.
const hourly = async (db: Parameters<Parameters<typeof withCaseDatabase>[0]>[0]) => (await db.query(
  `SELECT hour::text, scope::text, records::text, called::text, timeouts::text, rate_limited::text, supplier_unknown::text, unlinked::text
   FROM business_archive.moderation_metric_hourly ORDER BY hour, scope::text`)).rows;
// Feature: capacity-remediation, Property 8: 清理不改变小时汇总
test('retention leaves every row of moderation_metric_hourly unchanged', async () => {
  await withCaseDatabase(async db => {
    const seen = {runs: 0, rows: 0, deleted: 0, facts_removed: 0};
    await fc.assert(fc.asyncProperty(retentionDataset(), fc.constantFrom(1, 3, 5000), async (dataset, batchSize) => {
      await truncate(db, retentionTables);
      await seedRetention(db, dataset);
      const before = await hourly(db);
      const factsBefore = Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.moderation_metric_facts')).rows[0].n);
      const job = new RetentionJob(new PgRetentionStore(db), {settings: async () => ({auditDays: retentionAuditDays, moderationRequestDays: retentionRequestDays}),
        batchSize, now: () => retentionNow, sleep: async () => {}, log: () => {}});
      const deleted = await job.run();
      const factsAfter = Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.moderation_metric_facts')).rows[0].n);
      assert.deepEqual(await hourly(db), before);
      seen.runs++;
      seen.rows += before.length;
      seen.deleted += deleted.audit_records + deleted.linked_children;
      seen.facts_removed += factsBefore - factsAfter;
    }), propertyRuns);
    assert.equal(seen.runs, propertyRuns.numRuns);
    // Guards against a vacuous pass: rollup rows exist and records, with their facts, were deleted while the rollups stayed.
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `no ${name} in the generated data: ${JSON.stringify(seen)}`);
  });
});
