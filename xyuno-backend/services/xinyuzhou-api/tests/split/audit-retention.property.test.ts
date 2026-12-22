import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgRetentionStore} from '../../src/data/security-audit/retention-store.js';
import {RetentionJob} from '../../src/business/security-audit/retention.js';
import {
  retentionAuditDays, retentionDataset, retentionNow, retentionRequestDays, retentionTables, seedRetention, type RetentionDataset, type RetentionRecord,
} from './generators/retention.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';
const A = 'business_archive.';
const ids = async (db: Database, table: string, column: string) =>
  (await db.query<Record<string, string>>(`SELECT ${column} AS id FROM ${A}${table} ORDER BY 1`)).rows.map(row => row.id);
/** Children that must disappear with their audit record: no foreign key to the record, or ON DELETE CASCADE. */
const children = [['moderation_metric_facts', 'id'], ['security_audit_dashboard_projection', 'record_id'],
  ['security_audit_dashboard_index', 'record_id'], ['late_audit_links', 'record_id']] as const;
/**
 * Reference model, written from the retention rule and not from the SQL. A record is held back when
 *  - it has a pending review, or a review with an alert that is not closed, or
 *  - a record reconciled to it is not expired, or has a pending review or an unclosed alert itself.
 * Everything else that is expired is deleted. reconciled_to chains have depth 1 in the generated data, so a referencer has no
 * referencers: the referencer rule above is the whole recursion, and a referencer dragged along with its target is always itself deletable.
 */
function expectedAuditSurvivors(dataset: RetentionDataset) {
  const open = (record: RetentionRecord) => record.reviews.some(item => item.state === 'pending' || item.alerts.some(status => status !== 'closed'));
  const referencers = new Map<string, RetentionRecord[]>();
  for (const record of dataset.records) if (record.row.reconciled_to !== null)
    referencers.set(record.row.reconciled_to, [...referencers.get(record.row.reconciled_to) ?? [], record]);
  const held = (record: RetentionRecord) => open(record)
    || (referencers.get(record.row.id) ?? []).some(other => other.offset >= 0 || open(other));
  return dataset.records.filter(record => record.offset >= 0 || held(record)).map(record => record.row.id).sort();
}
const remaining = (list: number[]) => list.flatMap((offset, number) => offset >= 0 ? [number] : []);
// Feature: capacity-remediation, Property 7: 清理只删过期且未被引用的记录，并级联子表
test('retention deletes only expired, unreferenced audit records and cascades to their children', async () => {
  await withCaseDatabase(async db => {
    const seen = {runs: 0, deleted: 0, kept_expired: 0, linked: 0, pending: 0, alert: 0, by_recent: 0, by_open_referencer: 0, boundary: 0,
      cascaded: 0, requests: 0, bindings: 0, multi_batch: 0};
    await fc.assert(fc.asyncProperty(retentionDataset(), fc.constantFrom(1, 2, 7, 5000), async (dataset, batchSize) => {
      await truncate(db, retentionTables);
      await seedRetention(db, dataset);
      const before = {
        children: Object.fromEntries(await Promise.all(children.map(async ([table, column]) => [table, await ids(db, table, column)]))) as Record<typeof children[number][0], string[]>,
        reviews: await ids(db, 'risk_reviews', 'id'),
        alerts: await ids(db, 'moderation_alerts', 'object_key'),
      };
      assert.deepEqual(await ids(db, 'security_audit_records', 'id'), dataset.records.map(record => record.row.id).sort());
      const logs: Record<string, unknown>[] = [];
      const job = new RetentionJob(new PgRetentionStore(db), {settings: async () => ({auditDays: retentionAuditDays, moderationRequestDays: retentionRequestDays}),
        batchSize, now: () => retentionNow, sleep: async () => {}, log: event => logs.push(event)});
      const deleted = await job.run();
      assert.deepEqual(logs.map(log => log.event), ['audit_retention'], 'no batch may fail on depth-1 reconciled_to chains');

      // Audit records: exactly the model's survivors.
      const survivors = expectedAuditSurvivors(dataset);
      const after = await ids(db, 'security_audit_records', 'id');
      assert.deepEqual(after, survivors);
      assert.equal(deleted.audit_records + deleted.linked_children, dataset.records.length - survivors.length);
      // De-duplication rows: exactly the unexpired ones.
      assert.deepEqual(await ids(db, 'moderation_requests', 'id'), remaining(dataset.requests).map(number => 'req-' + number).sort());
      assert.deepEqual(await ids(db, 'moderation_request_bindings', 'request_id'), remaining(dataset.bindings).map(number => 'bind-' + number).sort());
      assert.equal(deleted.moderation_requests, dataset.requests.length - remaining(dataset.requests).length);
      assert.equal(deleted.bindings, dataset.bindings.length - remaining(dataset.bindings).length);
      // Children: none points at a deleted record, and records that stay keep every child they had.
      for (const [table, column] of children) {
        const rows = await ids(db, table, column);
        assert.deepEqual(rows, before.children[table].filter(id => survivors.includes(id)), table);
        for (const id of rows) assert.ok(survivors.includes(id), `${table} row for deleted record ${id}`);
        seen.cascaded += before.children[table].length - rows.length;
      }
      // Reviews and alerts have no foreign key to the record and are not retention targets.
      assert.deepEqual(await ids(db, 'risk_reviews', 'id'), before.reviews);
      assert.deepEqual(await ids(db, 'moderation_alerts', 'object_key'), before.alerts);

      seen.runs++;
      seen.deleted += dataset.records.length - survivors.length;
      seen.linked += deleted.linked_children;
      seen.requests += deleted.moderation_requests;
      seen.bindings += deleted.bindings;
      if (batchSize < dataset.records.length - survivors.length) seen.multi_batch++;
      const byId = new Map(dataset.records.map(record => [record.row.id, record]));
      for (const record of dataset.records) {
        if (record.offset === 0 || record.offset === -1) seen.boundary++;
        if (record.offset >= 0 || !survivors.includes(record.row.id)) continue;
        seen.kept_expired++;
        if (record.reviews.some(item => item.state === 'pending')) seen.pending++;
        if (record.reviews.some(item => item.alerts.some(status => status !== 'closed'))) seen.alert++;
        const refs = dataset.records.filter(other => other.row.reconciled_to === record.row.id);
        if (refs.some(other => other.offset >= 0)) seen.by_recent++;
        if (refs.some(other => other.offset < 0 && other.reviews.some(item => item.state === 'pending' || item.alerts.some(status => status !== 'closed'))))
          seen.by_open_referencer++;
        assert.ok(byId.has(record.row.id));
      }
    }), propertyRuns);
    assert.equal(seen.runs, propertyRuns.numRuns);
    // Guards against a vacuous pass: every rule and the cascade must have been exercised.
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `no ${name} in the generated data: ${JSON.stringify(seen)}`);
  });
});
