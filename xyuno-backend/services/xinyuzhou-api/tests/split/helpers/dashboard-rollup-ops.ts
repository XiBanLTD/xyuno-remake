import * as fc from 'fast-check';
import type {PoolClient} from 'pg';
import type {Database} from '../../../src/data/database.js';
import {PgDashboardIndexStore} from '../../../src/data/security-audit/dashboard-index-store.js';
import {PgDashboardRollupStore} from '../../../src/data/security-audit/dashboard-rollup-store.js';
import {PROJECTOR_VERSION, ROLLUP_VERSION, USER_ROLLUP_VERSION} from '../../../src/data/security-audit/dashboard-index.js';
import type {AuditPeriod, AuditScope} from '../../../src/business/ports/security-audit.js';
import {auditInputServices} from '../../../src/shared/security-audit-results.js';
import {auditDataset, insertAuditRecords, type AuditDataset, type AuditRecordRow} from '../generators/audit-records.js';
import {dashboardTables, densify, markProjectorCurrent, projectAll} from './dashboard-projection.js';
import {truncate} from './property.js';
/**
 * Shared by the generated pre-aggregation properties (capacity-remediation Properties 14 and 15): a scenario is a dataset whose records are
 * clustered on a few hours around period and Beijing-day boundaries, a period, and an operation sequence (insert, update, retention cleanup,
 * projection batch, Rollup_Builder run, version expiry) that leaves the hours built, dirty, unbuilt, outdated or holding queued records.
 * One Beijing day of the period may be filled with a record in each of its 24 hours (`fillDay`): only then can all of its hours be built
 * and its users be read from the day table, and the operations then leave that day whole, with an outdated hour, a dirty hour and so on.
 */
export const longAfter = new Date('2027-06-01T00:00:00Z');
export const rollupTables = ['security_audit_dashboard_rollup_hours', 'security_audit_dashboard_rollup_dirty', 'security_audit_dashboard_user_days', 'security_audit_user_days', 'security_audit_user_label_days'] as const;
const hourMs = 3600000, dayMs = 86400000;
/** 2026-01-01 00:00 China standard time: the first period start of the generated scenarios (a Beijing day boundary, UTC 16:00). */
const firstDay = Date.parse('2026-01-01T00:00:00+08:00');
export function scenarioPeriod(startDay: number, days: number): AuditPeriod {
  const start = firstDay + startDay * dayMs;
  return {days, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record', start_at: new Date(start).toISOString(), end_at: new Date(start + days * dayMs).toISOString()};
}
export type Op =
  | {t: 'insert'; n: number}
  | {t: 'update'; pick: number; kind: 'risk' | 'labels' | 'raw' | 'reconcile' | 'link' | 'tenant' | 'plain'; value: number}
  | {t: 'cleanup'; pick: number; n: number}
  | {t: 'project'; limit: number}
  | {t: 'build'; n: number}
  | {t: 'expire'; pick: number; which: 'rollup' | 'projector'}
const op: fc.Arbitrary<Op> = fc.oneof(
  {weight: 3, arbitrary: fc.record({t: fc.constant('insert' as const), n: fc.integer({min: 1, max: 12})})},
  {weight: 5, arbitrary: fc.record({
    t: fc.constant('update' as const), pick: fc.nat(1000), value: fc.nat(1000),
    kind: fc.constantFrom('risk', 'labels', 'raw', 'reconcile', 'link', 'tenant', 'plain' as const),
  }) as fc.Arbitrary<Op>},
  {weight: 2, arbitrary: fc.record({t: fc.constant('cleanup' as const), pick: fc.nat(1000), n: fc.integer({min: 1, max: 6})})},
  {weight: 5, arbitrary: fc.record({t: fc.constant('project' as const), limit: fc.constantFrom(1, 3, 10, 40)})},
  {weight: 6, arbitrary: fc.record({t: fc.constant('build' as const), n: fc.constantFrom(1, 2, 4, 50)})},
  {weight: 2, arbitrary: fc.record({t: fc.constant('expire' as const), pick: fc.nat(1000), which: fc.constantFrom('rollup', 'projector' as const)}) as fc.Arbitrary<Op>},
);
/** Hours (relative to the period start) where records cluster: the period edges, Beijing day boundaries and just outside the period. */
const hourChoices = (days: number) => [-1, 0, 1, 2, 23, 24, 25, 24 * days - 2, 24 * days - 1, 24 * days];
/** Offsets inside an hour: the boundaries (0 and 1 ms before the next hour), the same instant again and the middle. */
const offsetChoices = [0, 0, 1, 1800000, 3599998, 3599999];
const zw = '\u200b';
/** Labels and services that localeCompare as equal but differ as strings: their first occurrence decides the order of ties. */
const tieLabels = ['café', 'cafe\u0301', 'ads', 'ads' + zw, '色情', '色情' + zw];
const tieRisks = ['R1', 'R1' + zw, 'R2', 'R3', 'R3' + zw];
const tieServices = [auditInputServices[0], auditInputServices[0] + zw, auditInputServices[1] ?? auditInputServices[0]];
export interface Scenario {
  startDay: number; days: number;
  dataset: AuditDataset;
  slots: {hour: number; offset: number}[];
  tieSalt: number;
  /** Index of the Beijing day (modulo the period length) that gets one record per hour; negative: no such day. */
  fillDay: number;
  setup: 'none' | 'projected' | 'built';
  /** After the operations: project the queue and build every hour that needs it, so whole days are left usable (the other scenarios end in mixed states). */
  settle: boolean;
  ops: Op[];
  checkAt: number;
}
export const scenario: fc.Arbitrary<Scenario> = fc.record({
  startDay: fc.integer({min: 0, max: 5}), days: fc.constantFrom(1, 2, 3, 7, 30),
  dataset: auditDataset({minLength: 30, maxLength: 60}).map(densify),
  slots: fc.array(fc.record({hour: fc.nat(9), offset: fc.nat(offsetChoices.length - 1)}), {minLength: 60, maxLength: 60}),
  tieSalt: fc.nat(3),
  fillDay: fc.constantFrom(-1, 0, 0, 1, 1, 2),
  setup: fc.constantFrom('none', 'projected', 'built', 'built' as const),
  settle: fc.constantFrom(false, true),
  ops: fc.array(op, {minLength: 2, maxLength: 12}),
  checkAt: fc.nat(100),
}) as fc.Arbitrary<Scenario>;
/** The dataset rows with clustered times and tie strings, in insertion order. */
export function scenarioRows(s: Scenario): AuditRecordRow[] {
  const start = firstDay + s.startDay * dayMs;
  const choices = hourChoices(s.days);
  return [...fillRows(s, start), ...s.dataset.rows.map((row, index) => {
    const slot = s.slots[index];
    const tie = (index + s.tieSalt) % 4 === 0;
    return {
      ...row,
      request_time: new Date(start + choices[slot.hour] * hourMs + offsetChoices[slot.offset]).toISOString(),
      ...(tie ? {
        labels: tieLabels[(index >> 2) % tieLabels.length] + ',' + tieLabels[(index + 1) % tieLabels.length],
        risk_level: tieRisks[(index >> 1) % tieRisks.length], service_code: tieServices[index % tieServices.length],
        raw: {source: 'realtime_guardrail', direction: 'input', status: 'detected', modality: 'text'},
      } : {}),
    };
  })];
}
/** One visible request-stage record in the middle of each of the 24 hours of the fill day, linked to one of a few users, so that the users of the hours overlap. */
function fillRows(s: Scenario, start: number): AuditRecordRow[] {
  if (s.fillDay < 0) return [];
  const day = start + (s.fillDay % s.days) * dayMs;
  return Array.from({length: 24}, (_, hour) => ({
    id: 'fill-' + String(hour).padStart(2, '0'), detection_request_id: 'fill-det-' + hour, service_code: auditInputServices[0], bailian_request_id: null, data_id: null,
    provider_account_id: null, request_time: new Date(day + hour * hourMs + 1800000).toISOString(), risk_level: hour % 3 ? 'R1' : null, labels: null, suggestion: null,
    content: 'x', scan_result: null, raw: {source: 'realtime_guardrail', direction: hour % 2 ? 'input' : 'output', status: 'detected', modality: 'text'},
    account_id: 'fill-acct-' + (hour % 5), tenant_id: hour % 4 < 2 ? 'tenant-a' : 'tenant-b', card_id: null, conversation_id: null, link_evidence: null, reconciled_to: null,
  }));
}
/** What an operation sequence did and which hour states it reached; summed over runs to prove that a property does not run on empty states. */
export interface Coverage {
  runs: number; inserted: number; updated: number; deleted: number; projected: number; built: number; expired: number;
  hours: {builtClean: number; builtDirty: number; unbuilt: number; outdated: number; queued: number};
  /** Beijing days with at least one built marker: all 24 hours usable (the day table can serve the day), 24 markers but some hour not usable, fewer markers. */
  days: {usable: number; unusable: number; partial: number};
}
export const newCoverage = (): Coverage => ({runs: 0, inserted: 0, updated: 0, deleted: 0, projected: 0, built: 0, expired: 0,
  hours: {builtClean: 0, builtDirty: 0, unbuilt: 0, outdated: 0, queued: 0}, days: {usable: 0, unusable: 0, partial: 0}});
const hourText = (column: string) => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
export async function buildHours(db: Database, count: number) {
  const store = new PgDashboardRollupStore(db);
  let built = 0;
  while (built < count && (await store.buildNext(longAfter)).outcome === 'built') built++;
  return built;
}
const ids = async (db: Database) => (await db.query<{id: string}>('SELECT id FROM business_archive.security_audit_records ORDER BY id')).rows.map(row => row.id);
const risks = ['R0', 'R1', 'R2', 'R3', 'R4', 'high', null];
const labelValues = ['色情', 'ads,ads' + zw, null, 'café,cafe\u0301', '[{"label":"sexual","level":"high"}]'];
async function update(db: Database, target: string, other: string, o: Extract<Op, {t: 'update'}>) {
  const set = (sql: string, args: unknown[] = []) => db.query(`UPDATE business_archive.security_audit_records SET ${sql} WHERE id=$1`, [target, ...args]);
  switch (o.kind) {
    case 'risk': return set('risk_level=$2', [risks[o.value % risks.length]]);
    case 'labels': return set('labels=$2', [labelValues[o.value % labelValues.length]]);
    case 'raw': return set('raw=raw||$2::jsonb', [JSON.stringify([{status: 'not_checked'}, {direction: 'output'}, {model_id: 'm-1'}, {excluded_test_data: true}][o.value % 4])]);
    case 'reconcile': return set('reconciled_to=$2', [o.value % 2 && other !== target ? other : null]);
    case 'link': return set('account_id=$2,conversation_id=$3', [['acct-1', 'acct-2', null][o.value % 3], [null, 'conv-1'][o.value % 2]]);
    case 'tenant': return set('tenant_id=$2', [['tenant-a', 'tenant-b', null][o.value % 3]]);
    case 'plain': return set(`suggestion='changed'`);
  }
}
/**
 * Empties the tables, loads the scenario's setup and applies its operations in order. `after(index)` is called after every operation
 * (and with -1 after the setup) so a property can look at intermediate states.
 */
export async function runScenario(db: Database, s: Scenario, coverage: Coverage, after: (index: number) => Promise<void> = async () => {}) {
  const rows = scenarioRows(s);
  await truncate(db, [...dashboardTables, ...rollupTables]);
  await markProjectorCurrent(db);
  let next = 0;
  const insert = async (count: number) => {
    const present = new Set(await ids(db));
    const batch = rows.slice(next, next + count).map(row => ({...row, reconciled_to: row.reconciled_to && present.has(row.reconciled_to) ? row.reconciled_to : null}));
    next += batch.length;
    await insertAuditRecords(db, batch);
    coverage.inserted += batch.length;
  };
  await insert(Math.ceil(rows.length / 2));
  if (s.setup !== 'none') await projectAll(db);
  if (s.setup === 'built') coverage.built += await buildHours(db, Infinity);
  await after(-1);
  const index = new PgDashboardIndexStore(db);
  for (const [position, o] of s.ops.entries()) {
    switch (o.t) {
      case 'insert': await insert(o.n); break;
      case 'update': {
        const all = await ids(db);
        if (all.length) {
          await update(db, all[o.pick % all.length], all[(o.pick + 1 + o.value) % all.length], o);
          coverage.updated++;
        }
        break;
      }
      case 'cleanup': {
        // The cleanup transaction of the retention job: retention on, records nobody reconciles to; the index rows cascade.
        coverage.deleted += await db.transaction(async client => {
          await client.query(`SELECT set_config('xyuno.retention','on',true)`);
          return (await client.query(
            `DELETE FROM business_archive.security_audit_records WHERE id IN (
               SELECT r.id FROM business_archive.security_audit_records r
               WHERE NOT EXISTS (SELECT 1 FROM business_archive.security_audit_records x WHERE x.reconciled_to=r.id) ORDER BY r.id OFFSET $1 LIMIT $2)`,
            [o.pick % Math.max(1, (await ids(db)).length), o.n])).rowCount ?? 0;
        });
        break;
      }
      case 'project': coverage.projected += (await index.projectBatch(o.limit)).written; break;
      case 'build': coverage.built += await buildHours(db, o.n); break;
      case 'expire': {
        const column = o.which === 'rollup' ? 'rollup_version' : 'projector_version';
        coverage.expired += (await db.query(
          `UPDATE business_archive.security_audit_dashboard_rollup_hours SET ${column}=0 WHERE hour=(
             SELECT hour FROM business_archive.security_audit_dashboard_rollup_hours ORDER BY hour OFFSET $1 LIMIT 1)`,
          [o.pick % Math.max(1, Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours')).rows[0].n))])).rowCount ?? 0;
        break;
      }
    }
    await after(position);
  }
  if (s.settle) {
    await projectAll(db);
    coverage.built += await buildHours(db, Infinity);
    await after(s.ops.length);
  }
  coverage.runs++;
}
/** Counts the hours holding records or markers by state, for the coverage of a property. */
export async function sampleHourStates(db: Database, coverage: Coverage) {
  const counts = (await db.query<{state: string; n: string}>(
    `WITH h AS (
       SELECT DISTINCT date_trunc('hour',request_time,'UTC') AS hour FROM business_archive.security_audit_records
       UNION SELECT hour FROM business_archive.security_audit_dashboard_rollup_hours),
     q AS (SELECT DISTINCT date_trunc('hour',r.request_time,'UTC') AS hour FROM business_archive.security_audit_dashboard_queue d JOIN business_archive.security_audit_records r ON r.id=d.record_id)
     SELECT state, count(*) n FROM (
       SELECT CASE
         WHEN EXISTS (SELECT 1 FROM q WHERE q.hour=h.hour) THEN 'queued'
         WHEN b.hour IS NULL THEN 'unbuilt'
         WHEN b.rollup_version<>$1 OR b.projector_version<>$2 THEN 'outdated'
         WHEN EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_rollup_dirty d WHERE d.hour=h.hour) THEN 'builtDirty'
         ELSE 'builtClean' END AS state
       FROM h LEFT JOIN business_archive.security_audit_dashboard_rollup_hours b ON b.hour=h.hour) t GROUP BY state`, [ROLLUP_VERSION, PROJECTOR_VERSION])).rows;
  for (const {state, n} of counts) coverage.hours[state as keyof Coverage['hours']] += Number(n);
  const usable = new Set(await usableHours(db));
  const markers = new Map<number, string[]>();
  for (const hour of (await db.query<{h: string}>(`SELECT ${hourText('hour')} AS h FROM business_archive.security_audit_dashboard_rollup_hours`)).rows.map(row => row.h))
    markers.set(beijingDay(hour), [...markers.get(beijingDay(hour)) ?? [], hour]);
  for (const hours of markers.values()) coverage.days[hours.length === 24 ? hours.every(hour => usable.has(hour)) ? 'usable' : 'unusable' : 'partial']++;
}
/** Start (UTC ms) of the Beijing day an hour (ISO text) belongs to: Beijing midnight is 16:00 UTC the day before. */
const beijingDay = (hour: string) => Math.floor((Date.parse(hour) + 8 * hourMs) / dayMs) * dayMs - 8 * hourMs;
/** Beijing days (as the first hour, ISO text) all of whose 24 hours satisfy the usability condition of the invariant. */
export async function usableDays(db: Database): Promise<string[]> {
  const days = new Map<number, number>();
  for (const hour of await usableHours(db)) days.set(beijingDay(hour), (days.get(beijingDay(hour)) ?? 0) + 1);
  return [...days].filter(([, count]) => count === 24).map(([day]) => new Date(day).toISOString().replace('.000Z', 'Z'));
}
/** Records of the pending queue inside the period and scope: what the summary reports as unprojected. Independent of the summary code. */
export async function queuedInScope(db: Database, scope: AuditScope, period: AuditPeriod) {
  return Number((await db.query<{n: string}>(
    `SELECT count(*) n FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records r ON r.id=q.record_id
     WHERE r.reconciled_to IS NULL AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
      AND COALESCE(r.raw->>'excluded_test_data','false')<>'true' AND r.request_time>=$1::timestamptz AND r.request_time<$2::timestamptz
      AND ($3 OR r.tenant_id=$4) AND ($5 OR r.risk_level IS DISTINCT FROM 'R4')`,
    [period.start_at, period.end_at, scope.superadmin, scope.tenant_id ?? null, scope.include_risk_profile === true])).rows[0].n);
}
// ---- Property 15: the stored hour against its recomputation ----
const cell = 'r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version';
const userCounts = 'record_count,risk_count,cloud_count,publication_count,rejected_count,input_count,output_count,unknown_count,realtime_count';
/** Hours that satisfy the usability condition of the invariant: current versions, no change-log row, no queued record inside the hour. */
export async function usableHours(db: Database): Promise<string[]> {
  return (await db.query<{h: string}>(
    `SELECT ${hourText('b.hour')} AS h FROM business_archive.security_audit_dashboard_rollup_hours b
     WHERE b.rollup_version=$1 AND b.projector_version=$2
      AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_rollup_dirty d WHERE d.hour=b.hour)
      AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records r ON r.id=q.record_id
        WHERE r.request_time>=b.hour AND r.request_time<b.hour+interval '1 hour')
     ORDER BY b.hour`, [ROLLUP_VERSION, PROJECTOR_VERSION])).rows.map(row => row.h);
}
/** Rollup rows and user rows of an hour as sorted JSON texts (jsonb prints equal documents identically). */
async function storedHour(client: PoolClient, hour: string) {
  const texts = async (sql: string) => (await client.query<{t: string}>(sql, [hour])).rows.map(row => row.t).sort();
  return {
    rollup: await texts(`SELECT row_to_json(x)::text AS t FROM (SELECT level,tenant_id,${cell},segment,stats FROM business_archive.security_audit_dashboard_rollup WHERE hour=$1::timestamptz) x`),
    users: await texts(`SELECT row_to_json(x)::text AS t FROM (SELECT tenant_id,account_id,${cell},views FROM business_archive.security_audit_dashboard_rollup_users WHERE hour=$1::timestamptz) x`),
    // The user audit's part of the hour (PG9 U4), rebuilt by the same transaction.
    userOverview: await texts(`SELECT row_to_json(x)::text AS t FROM (SELECT level,tenant_id,r4,linked,service_code,pub_status,n,risk_n FROM business_archive.security_audit_user_overview WHERE hour=$1::timestamptz) x`),
    userHours: await texts(`SELECT row_to_json(x)::text AS t FROM (SELECT tenant_id,account_id,r4,${userCounts},last_time FROM business_archive.security_audit_user_hours WHERE hour=$1::timestamptz) x`),
    userLabels: await texts(`SELECT row_to_json(x)::text AS t FROM (SELECT tenant_id,account_id,r4,label,n,first_time,first_id,first_ord FROM business_archive.security_audit_user_label_hours WHERE hour=$1::timestamptz) x`),
    userUnits: await texts(`SELECT row_to_json(x)::text AS t FROM (SELECT tenant_id,account_id,r4,unit FROM business_archive.security_audit_user_unit_hours WHERE hour=$1::timestamptz) x`),
    marker: (await client.query<{n: string}>(
      'SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1::timestamptz AND rollup_version=$2 AND projector_version=$3 AND users_rollup_version=$4',
      [hour, ROLLUP_VERSION, PROJECTOR_VERSION, USER_ROLLUP_VERSION])).rows[0].n,
  };
}
class Discard extends Error {}
/**
 * The stored rows of an hour and the rows of "deleting the hour's pre-aggregation and recomputing it right away", in one transaction
 * that is rolled back afterwards, so the checked state stays what the operations made it.
 */
export async function storedAndRecomputed(db: Database, hour: string) {
  const store = new PgDashboardRollupStore(db) as unknown as {build(client: PoolClient, hour: string): Promise<{outcome: string}>};
  let result!: {stored: Awaited<ReturnType<typeof storedHour>>; recomputed: Awaited<ReturnType<typeof storedHour>>};
  await db.transaction(async client => {
    const stored = await storedHour(client, hour);
    const outcome = await store.build(client, hour);
    if (outcome.outcome !== 'built') throw new Error('recomputation of a usable hour was not built: ' + JSON.stringify(outcome));
    result = {stored, recomputed: await storedHour(client, hour)};
    throw new Discard();
  }).catch(error => { if (!(error instanceof Discard)) throw error; });
  return result;
}
/** The rows of the day table for a Beijing day (given as its first hour, ISO text), as sorted JSON texts. */
export async function storedDayRows(client: PoolClient, dayStart: string) {
  return (await client.query<{t: string}>(
    `SELECT row_to_json(x)::text AS t FROM (SELECT day::text,tenant_id,account_id,${cell},views FROM business_archive.security_audit_dashboard_user_days
      WHERE day=($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date) x`, [dayStart])).rows.map(row => row.t).sort();
}
/**
 * The day rows of a day whose 24 hours are usable, and what they have to be: the union of the user rows of the 24 hours, one row per user and
 * cell with the views bits OR-ed. The hours of such a day are checked against their own recomputation (storedAndRecomputed), so the union of their
 * stored rows is the union of the recomputed rows.
 */
export async function storedAndUnionOfHours(db: Database, dayStart: string) {
  return db.transaction(async client => ({
    stored: await storedDayRows(client, dayStart),
    union: (await client.query<{t: string}>(
      `SELECT row_to_json(x)::text AS t FROM (SELECT ($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date::text AS day,tenant_id,account_id,${cell},bit_or(views)::integer AS views
        FROM business_archive.security_audit_dashboard_rollup_users WHERE hour>=$1::timestamptz AND hour<$1::timestamptz+interval '24 hours'
        GROUP BY tenant_id,account_id,${cell}) x`, [dayStart])).rows.map(row => row.t).sort(),
  }), {readOnlySnapshot: true});
}
/**
 * The rows of the user audit's day tables for a day whose 24 hours are usable, and what they have to be: the counts of the 24 hour rows added, the latest time
 * the maximum, the first occurrence of a label the smallest by (first_time, first_id, first_ord).
 */
export async function storedAndUnionOfUserHours(db: Database, dayStart: string) {
  const day = `($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date`, window = `hour>=$1::timestamptz AND hour<$1::timestamptz+interval '24 hours'`;
  const texts = async (client: PoolClient, sql: string) => (await client.query<{t: string}>(sql, [dayStart])).rows.map(row => row.t).sort();
  return db.transaction(async client => ({
    stored: {
      users: await texts(client, `SELECT row_to_json(x)::text AS t FROM (SELECT day::text,tenant_id,account_id,r4,${userCounts},last_time FROM business_archive.security_audit_user_days WHERE day=${day}) x`),
      labels: await texts(client, `SELECT row_to_json(x)::text AS t FROM (SELECT day::text,tenant_id,account_id,r4,label,n,first_time,first_id,first_ord FROM business_archive.security_audit_user_label_days WHERE day=${day}) x`),
    },
    union: {
      users: await texts(client, `SELECT row_to_json(x)::text AS t FROM (SELECT ${day}::text AS day,tenant_id,account_id,r4,${userCounts.split(',').map(column => `sum(${column})::integer AS ${column}`).join(',')},max(last_time) AS last_time
        FROM business_archive.security_audit_user_hours WHERE ${window} GROUP BY tenant_id,account_id,r4) x`),
      labels: await texts(client, `SELECT row_to_json(x)::text AS t FROM (SELECT DISTINCT ON (tenant_id,account_id,r4,label) ${day}::text AS day,tenant_id,account_id,r4,label,
          sum(n) OVER (PARTITION BY tenant_id,account_id,r4,label)::integer AS n,first_time,first_id,first_ord
        FROM business_archive.security_audit_user_label_hours WHERE ${window} ORDER BY tenant_id,account_id,r4,label,first_time,first_id,first_ord) x`),
    },
  }), {readOnlySnapshot: true});
}
