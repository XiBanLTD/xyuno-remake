import * as fc from 'fast-check';
import type {Database} from '../../../src/data/database.js';
import {PgDashboardIndexStore} from '../../../src/data/security-audit/dashboard-index-store.js';
import {auditDataset, auditRecordTables, insertAuditRecords, type AuditRecordRow} from './audit-records.js';
/**
 * Generators and seeding for the retention cleanup properties (design C11, RetentionJob).
 * Times are second offsets from the cutoff of the table they belong to, so the boundary is explicit:
 * request_time / created_at < cutoff is expired (offset < 0); an offset of 0 is exactly the cutoff and is kept.
 * Value sets come from migrations 0021 (risk_reviews.state), 0030 (moderation_alerts), 0022/0023 (de-duplication tables).
 */
export const retentionNow = Date.parse('2026-06-01T00:00:00Z');
export const retentionAuditDays = 30;
export const retentionRequestDays = 7;
const day = 86400_000;
export const auditCutoff = new Date(retentionNow - retentionAuditDays * day);
export const requestCutoff = new Date(retentionNow - retentionRequestDays * day);
export const reviewStates = ['pending', 'confirmed', 'dismissed'] as const;
export const alertStatuses = ['open', 'claimed', 'closed'] as const;
export const reviewDirections = ['input', 'output', 'card'] as const;
export type ReviewState = typeof reviewStates[number];
export type AlertStatus = typeof alertStatuses[number];
export interface GeneratedReview {direction: typeof reviewDirections[number]; state: ReviewState; alerts: AlertStatus[]}
export interface RetentionRecord {
  row: AuditRecordRow;
  /** Seconds relative to the audit cutoff: negative is expired, 0 is exactly the cutoff. */
  offset: number;
  reviews: GeneratedReview[];
  /** A row in security_audit_dashboard_projection (the evidence cache) exists. */
  cached: boolean;
  /** A row in late_audit_links exists. */
  late: boolean;
  /** The dashboard index row is kept; otherwise it is removed after projection so only some records have one. */
  indexed: boolean;
}
export interface RetentionDataset {
  records: RetentionRecord[];
  /** moderation_requests.created_at as seconds relative to the request cutoff. */
  requests: number[];
  /** moderation_request_bindings.created_at as seconds relative to the request cutoff. */
  bindings: number[];
}
export interface RetentionDatasetOptions {maxRecords?: number; maxDedup?: number}
/** Offsets: a third are the boundary values -1/0/+1, the rest spread over 60 days on either side. */
const offset = fc.oneof(
  {weight: 3, arbitrary: fc.constantFrom(-1, 0, 1)},
  {weight: 3, arbitrary: fc.integer({min: -60 * 86400, max: -2})},
  {weight: 3, arbitrary: fc.integer({min: 2, max: 60 * 86400})},
);
const review = fc.record({
  direction: fc.constantFrom(...reviewDirections),
  state: fc.constantFrom(...reviewStates),
  alerts: fc.array(fc.constantFrom(...alertStatuses), {maxLength: 2}),
});
// At most one review per direction: risk_reviews is unique on (tenant_id, audit_record_id, account_id, direction).
const reviews = fc.option(fc.uniqueArray(review, {maxLength: 3, selector: item => item.direction}), {freq: 3, nil: [] as GeneratedReview[]});
const extras = fc.record({
  offset, reviews, reconcile: fc.option(fc.nat(), {freq: 3, nil: null}),
  cached: fc.boolean(), late: fc.boolean(), indexed: fc.boolean(),
});
/**
 * Audit records with the full field variety of audit-records.ts, plus times relative to the cutoff, risk reviews with alerts,
 * dashboard children, and de-duplication rows.
 * reconciled_to chains are limited to depth 1: a record points only at a record that points at nothing, so a referencer never
 * has referencers of its own. RetentionJob checks one level of referencers and deletes referencers together with their target;
 * a deeper chain whose tail is kept makes that statement fail the foreign key and the batch is skipped (see
 * audit-retention.integration.test.ts), which is not the behaviour these properties describe.
 */
export function retentionDataset(options: RetentionDatasetOptions = {}): fc.Arbitrary<RetentionDataset> {
  const {maxRecords = 30, maxDedup = 8} = options;
  return auditDataset({maxLength: maxRecords}).chain(dataset => fc.record({
    extras: fc.array(extras, {minLength: dataset.rows.length, maxLength: dataset.rows.length}),
    requests: fc.array(offset, {maxLength: maxDedup}),
    bindings: fc.array(offset, {maxLength: maxDedup}),
  }).map(({extras: list, requests, bindings}) => {
    const roots: string[] = [];
    const records = dataset.rows.map((generated, index): RetentionRecord => {
      const {reconcile, ...rest} = list[index];
      const reconciled_to = reconcile !== null && roots.length ? roots[reconcile % roots.length] : null;
      if (reconciled_to === null) roots.push(generated.id);
      return {...rest, row: {...generated, reconciled_to}};
    });
    return {records, requests, bindings};
  }));
}
/** Tables the cleanup reads or deletes from, plus the derived tables it cascades to. */
export const retentionTables = [
  ...auditRecordTables, 'security_audit_dashboard_queue', 'security_audit_dashboard_index', 'security_audit_dashboard_projection',
  'late_audit_links', 'moderation_alerts', 'risk_reviews', 'moderation_requests', 'moderation_request_bindings',
] as const;
const at = (cutoff: Date, seconds: number) => new Date(cutoff.getTime() + seconds * 1000);
export const reviewId = (recordId: string, direction: string) => `rv-${recordId}-${direction}`;
/**
 * Inserts the dataset. Audit rows go in first (their triggers fill the facts, the hourly rollup and the projection queue);
 * the queue is then drained through PgDashboardIndexStore.projectBatch so index rows exist, and the index rows of
 * records marked indexed=false are removed again.
 */
export async function seedRetention(db: Database, dataset: RetentionDataset) {
  await insertAuditRecords(db, dataset.records.map(({row, offset: seconds}) => ({...row, request_time: at(auditCutoff, seconds).toISOString()})));
  const store = new PgDashboardIndexStore(db);
  for (let guard = 0; guard < 100 && (await store.projectBatch(1000)).claimed > 0; guard++);
  const without = dataset.records.filter(record => !record.indexed).map(record => record.row.id);
  if (without.length) await db.query('DELETE FROM business_archive.security_audit_dashboard_index WHERE record_id=ANY($1::text[])', [without]);
  const cached = dataset.records.filter(record => record.cached).map(record => record.row.id);
  if (cached.length) await db.query(
    `INSERT INTO business_archive.security_audit_dashboard_projection(record_id,revision,evidence) SELECT unnest($1::text[]),1,'{}'::jsonb`, [cached]);
  const late = dataset.records.filter(record => record.late).map(record => record.row.id);
  if (late.length) await db.query(
    `INSERT INTO business_archive.late_audit_links(record_id,supplier_account_id) SELECT unnest($1::text[]),'sup' ON CONFLICT DO NOTHING`, [late]);
  for (const {row, reviews: list} of dataset.records) for (const item of list) {
    const id = reviewId(row.id, item.direction);
    await db.query(
      `INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction,state) VALUES($1,$2,'t1','acc',$3,$4)`,
      [id, row.id, item.direction, item.state]);
    for (const [number, status] of item.alerts.entries()) await db.query(
      `INSERT INTO business_archive.moderation_alerts(tenant_id,kind,object_key,level,status,first_at,last_at,risk_review_id)
       VALUES('t1','r4_exposure',$1,'R4',$2,now(),now(),$3)`, [`${id}-${number}`, status, id]);
  }
  for (const [number, seconds] of dataset.requests.entries()) await db.query(
    `INSERT INTO business_archive.moderation_requests(id,content_digest,created_at) VALUES($1,'d',$2)`, ['req-' + number, at(requestCutoff, seconds)]);
  for (const [number, seconds] of dataset.bindings.entries()) await db.query(
    `INSERT INTO business_archive.moderation_request_bindings(tenant_id,account_id,request_id,binding,created_at) VALUES('t','a',$1,'x',$2)`,
    ['bind-' + number, at(requestCutoff, seconds)]);
}
