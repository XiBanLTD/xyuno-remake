import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {insertAuditRecords, type AuditRecordRow} from './generators/audit-records.js';
import {userAuditScenario} from './generators/audit-users.js';
import {dashboardTables, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {buildHours, rollupTables} from './helpers/dashboard-rollup-ops.js';
import {fixtureStart, dayMs, hourMs} from './helpers/audit-users-fixture.js';
import {assertUsableEqualsDirect, emptyCompared, someScopes, usableUserHours, type Compared} from './helpers/user-rollup-checks.js';
import {userRollupTables} from './helpers/user-rollup-schema.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';
// Feature: PG9 audit aggregation, U4: the pre-aggregation of the user audit equals the direct read
// After any sequence of inserts, updates (of every column the user audit reads, link_evidence included), retention cleanup, projection batches, builder
// runs and out-of-date user versions, every hour the user audit may read from the tables (current versions, no change-log row, no queued record in the
// hour), every whole Beijing day of such hours (from the hour rows and from the day tables) and the run of them equal what the direct read of the audit
// table (legacyReadAuditUsers) answers for the same window, for a superadmin, a tenant without and a tenant with the risk profile.
type Op =
  | {t: 'insert'; n: number}
  | {t: 'update'; pick: number; kind: 'risk' | 'labels' | 'raw' | 'reconcile' | 'account' | 'tenant' | 'evidence' | 'conversation' | 'plain'; value: number}
  | {t: 'cleanup'; pick: number; n: number}
  | {t: 'project'; limit: number}
  | {t: 'build'; n: number}
  | {t: 'expire'; pick: number};
const op: fc.Arbitrary<Op> = fc.oneof(
  {weight: 3, arbitrary: fc.record({t: fc.constant('insert' as const), n: fc.integer({min: 1, max: 30})})},
  {weight: 6, arbitrary: fc.record({
    t: fc.constant('update' as const), pick: fc.nat(1000), value: fc.nat(1000),
    kind: fc.constantFrom('risk', 'labels', 'raw', 'reconcile', 'account', 'tenant', 'evidence', 'evidence', 'conversation', 'plain' as const),
  }) as fc.Arbitrary<Op>},
  {weight: 2, arbitrary: fc.record({t: fc.constant('cleanup' as const), pick: fc.nat(1000), n: fc.integer({min: 1, max: 8})})},
  {weight: 5, arbitrary: fc.record({t: fc.constant('project' as const), limit: fc.constantFrom(1, 5, 50)})},
  {weight: 6, arbitrary: fc.record({t: fc.constant('build' as const), n: fc.constantFrom(1, 3, 100)})},
  {weight: 2, arbitrary: fc.record({t: fc.constant('expire' as const), pick: fc.nat(1000)})},
);
const scenario = fc.record({
  base: userAuditScenario, ops: fc.array(op, {minLength: 2, maxLength: 12}), checkAt: fc.nat(100), fillDay: fc.constantFrom(-1, 0, 0, 1, 1),
  /** how many of the rows exist when the operations start */
  first: fc.constantFrom(0.3, 0.6, 1),
});
type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;
/** One record in each hour of one Beijing day of the period, so that a whole day can be built (users overlap between the hours). */
function fillRows(s: Scenario): AuditRecordRow[] {
  if (s.fillDay < 0) return [];
  const start = fixtureStart + (s.base.startDay + (s.fillDay % s.base.days)) * dayMs;
  return Array.from({length: 24}, (_, hour) => ({
    id: 'fill-' + String(hour).padStart(2, '0'), detection_request_id: 'fill-det-' + hour, service_code: 'query_security_check_pro', bailian_request_id: null, data_id: null,
    provider_account_id: null, request_time: new Date(start + hour * hourMs + 1800000).toISOString(), risk_level: ['high', 'R1', null, 'R4', 'medium'][hour % 5],
    labels: hour % 2 ? 'fraud,ads' : null, suggestion: null, content: null, scan_result: null,
    raw: hour % 3 ? {source: 'provider_history'} : {source: 'realtime_guardrail', direction: 'input', input_attribution: 'current_user', content_source: 'current_user', request_id: 'fill-req'},
    account_id: 'fill-acct-' + (hour % 4), tenant_id: hour % 4 < 2 ? 'tenant-a' : 'tenant-b', card_id: null,
    conversation_id: null, link_evidence: hour % 3 ? null : {direction: 'input'}, reconciled_to: null,
  }));
}
const evidence = [{direction: 'input', message_id: 'msg-1'}, {direction: 'output', message_id: 'msg-1'}, {direction: 'input'}, null, {direction: 'input', message_id: 'msg-2'}];
const risks = ['R0', 'R1', 'R2', 'R3', 'R4', 'high', 'none', null];
const labelValues = ['色情', 'ads,ads\u200b', null, 'café,cafe\u0301', '[{"label":"sexual","level":"high"}]', 'fraud'];
const ids = async (db: Database) => (await db.query<{id: string}>('SELECT id FROM business_archive.security_audit_records ORDER BY id')).rows.map(row => row.id);
async function update(db: Database, target: string, other: string, o: Extract<Op, {t: 'update'}>) {
  const set = (sql: string, args: unknown[] = []) => db.query(`UPDATE business_archive.security_audit_records SET ${sql} WHERE id=$1`, [target, ...args]);
  switch (o.kind) {
    case 'risk': return set('risk_level=$2', [risks[o.value % risks.length]]);
    case 'labels': return set('labels=$2', [labelValues[o.value % labelValues.length]]);
    case 'raw': return set('raw=raw||$2::jsonb', [JSON.stringify([{status: 'rejected'}, {direction: 'output'}, {status: 7}, {excluded_test_data: true}, {related_account_id: 'someone'}, {input_attribution: 'other'}][o.value % 6])]);
    case 'reconcile': return set('reconciled_to=$2', [o.value % 2 && other !== target ? other : null]);
    case 'account': return set('account_id=$2', [['acct-1', 'acct-2', null, ''][o.value % 4]]);
    case 'tenant': return set('tenant_id=$2', [['tenant-a', 'tenant-b', null][o.value % 3]]);
    case 'evidence': return set('link_evidence=$2::jsonb', [JSON.stringify(evidence[o.value % evidence.length])]);
    case 'conversation': return set('conversation_id=$2', [[null, 'conv-0', 'conv-1'][o.value % 3]]);
    case 'plain': return set(`suggestion='changed'`);
  }
}
async function run(db: Database, s: Scenario, seen: Counts, check: (where: string) => Promise<void>) {
  const rows = [...fillRows(s), ...s.base.rows];
  await truncate(db, [...dashboardTables, ...rollupTables, ...userRollupTables]);
  await markProjectorCurrent(db);
  const coverage = {start_at: new Date(fixtureStart + (s.base.startDay - 20) * dayMs).toISOString(), watermark: new Date(fixtureStart + (s.base.startDay + 40) * dayMs).toISOString()};
  await db.query('UPDATE business_archive.security_audit_settings SET start_at=$1::timestamptz,watermark=$2::timestamptz WHERE singleton', [coverage.start_at, coverage.watermark]);
  let next = 0;
  const insert = async (count: number) => {
    const present = new Set(await ids(db));
    const batch = rows.slice(next, next + count).map(row => ({...row, reconciled_to: row.reconciled_to && present.has(row.reconciled_to) ? row.reconciled_to : null}));
    next += batch.length;
    await insertAuditRecords(db, batch);
    seen.inserted += batch.length;
  };
  await insert(Math.ceil(rows.length * s.first));
  await projectAll(db);
  await buildHours(db, Infinity);
  const checkpoint = s.checkAt % (s.ops.length + 1) - 1;
  if (checkpoint === -1) await check('after the setup');
  for (const [position, o] of s.ops.entries()) {
    switch (o.t) {
      case 'insert': await insert(o.n); break;
      case 'update': {
        const all = await ids(db);
        if (all.length) { await update(db, all[o.pick % all.length], all[(o.pick + 1 + o.value) % all.length], o); seen.updated++; }
        break;
      }
      case 'cleanup': {
        seen.deleted += await db.transaction(async client => {
          await client.query(`SELECT set_config('xyuno.retention','on',true)`);
          return (await client.query(
            `DELETE FROM business_archive.security_audit_records WHERE id IN (
               SELECT r.id FROM business_archive.security_audit_records r
               WHERE NOT EXISTS (SELECT 1 FROM business_archive.security_audit_records x WHERE x.reconciled_to=r.id) ORDER BY r.id OFFSET $1 LIMIT $2)`,
            [o.pick % Math.max(1, (await ids(db)).length), o.n])).rowCount ?? 0;
        });
        break;
      }
      case 'project': {
        seen.projected += (await new PgDashboardIndexStore(db).projectBatch(o.limit)).written;
        break;
      }
      case 'build': seen.built += await buildHours(db, o.n); break;
      case 'expire': {
        const count = Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours')).rows[0].n);
        seen.expired += (await db.query(
          `UPDATE business_archive.security_audit_dashboard_rollup_hours SET users_rollup_version=0 WHERE hour=(SELECT hour FROM business_archive.security_audit_dashboard_rollup_hours ORDER BY hour OFFSET $1 LIMIT 1)`,
          [o.pick % Math.max(1, count)])).rowCount ?? 0;
        break;
      }
    }
    if (position === checkpoint) await check(`after operation ${position}`);
  }
  await check('at the end of the operations');
  // Everything projected and built: all hours are usable, so every hour and every whole day is compared.
  await projectAll(db);
  seen.built += await buildHours(db, Infinity);
  await check('after settling');
}
interface Counts {inserted: number; updated: number; deleted: number; projected: number; built: number; expired: number; runs: number; compared: Compared; unusableAtCheck: number}
test('every hour, whole day and run the user audit may read from the tables equals the direct read, after any operation sequence', {timeout: 3_000_000}, async () => {
  await withCaseDatabase(async db => {
    const seen: Counts = {inserted: 0, updated: 0, deleted: 0, projected: 0, built: 0, expired: 0, runs: 0, compared: emptyCompared(), unusableAtCheck: 0};
    await fc.assert(fc.asyncProperty(scenario, async s => {
      const check = async (where: string) => {
        const markers = Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours')).rows[0].n);
        const compared = await assertUsableEqualsDirect(db, someScopes, `${where} of ${JSON.stringify(s.ops)}`, emptyCompared(), {hours: 6, offset: s.checkAt});
        seen.unusableAtCheck += markers - (await usableUserHours(db)).length;
        for (const key of Object.keys(compared) as (keyof Compared)[]) seen.compared[key] += compared[key];
      };
      await run(db, s, seen, check);
      seen.runs++;
    }), propertyRuns);
    const report = JSON.stringify(seen);
    assert.ok(seen.inserted > 0 && seen.updated > 0 && seen.deleted > 0 && seen.projected > 0 && seen.built > 0 && seen.expired > 0, 'operations not exercised: ' + report);
    assert.ok(seen.compared.hours > 300 && seen.compared.days > 20 && seen.compared.windows > 30 && seen.compared.users > 500, 'compared too little: ' + report);
    assert.ok(seen.unusableAtCheck > 10, 'no hour was out of date at a check: ' + report);
  });
});
