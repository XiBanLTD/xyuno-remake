import assert from 'node:assert/strict';
import type {Database} from '../../../src/data/database.js';
import type {AuditPeriod, AuditScope, AuditUsers} from '../../../src/business/ports/security-audit.js';
import {identity, legacyReadAuditUsers, top} from '../../../src/data/security-audit/users.js';
import {auditRequestStage} from '../../../src/shared/security-audit-results.js';
/**
 * The reference of the user audit pre-aggregation: what the tables of migration 0049 hold, read back the way the user audit reads them (PG9 design,
 * 3.4), against the direct read of the audit table (legacyReadAuditUsers, the pre-aggregation's definition) over the same window.
 * The window is a run of whole UTC hours; `source: 'days'` reads the Beijing day tables for a window that is exactly one Beijing day.
 * Everything the tables can answer is compared: the summary counts, the publication statuses, the stages, and per user all the counts, the
 * active days, the last time (as text), the realtime hits and the top labels, in the order of the list.
 */
export interface Window {start: string; end: string}
const scopeIs = (scope: AuditScope) => ({level: scope.superadmin ? 'all' : 'tenant', tenant: scope.superadmin ? null : scope.tenant_id ?? null, r4: scope.superadmin === true || scope.include_risk_profile === true});
const stageNames: Record<string, string> = {input: '输入检测', output: '输出检测', unknown: '其他检测阶段', card: '卡片发布审核'};
const q = <T>(db: Database, sql: string, args: unknown[]) => db.query<T & Record<string, unknown>>(sql, args).then(result => result.rows);
type Overview = {service_code: string; linked: boolean; pub_status: string | null; n: number; risk_n: number};
function stagesOf(rows: Overview[]) {
  const stages = ['input', 'output', 'unknown', 'card'].map(id => ({id, name: stageNames[id], total: 0, risk_count: 0}));
  for (const row of rows) {
    const stage = stages.find(item => item.id === (row.service_code === 'card_publication_review' ? 'card' : auditRequestStage(row.service_code)))!;
    stage.total += row.n; stage.risk_count += row.risk_n;
  }
  return stages;
}
export async function expectedFromTables(db: Database, scope: AuditScope, window: Window, source: 'hours' | 'days') {
  const {level, tenant, r4} = scopeIs(scope);
  const hourWindow = 'hour>=$1::timestamptz AND hour<$2::timestamptz';
  const overview = (await q<Overview>(db,
    `SELECT service_code,linked,pub_status,sum(n)::integer n,sum(risk_n)::integer risk_n FROM business_archive.security_audit_user_overview
     WHERE ${hourWindow} AND level=$3 AND ($4::text IS NULL OR tenant_id=$4) AND ($5 OR NOT r4) GROUP BY service_code,linked,pub_status`, [window.start, window.end, level, tenant, r4]));
  const sum = (rows: Overview[], key: 'n' | 'risk_n', where: (row: Overview) => boolean) => rows.filter(where).reduce((total, row) => total + row[key], 0);
  const isCloud = (row: Overview) => row.service_code !== 'card_publication_review', isLinked = (row: Overview) => row.linked;
  const publication_status = (await q<{status: string; count: number}>(db,
    `SELECT COALESCE(pub_status,'unknown') status,sum(n)::integer count FROM business_archive.security_audit_user_overview
     WHERE ${hourWindow} AND level=$3 AND ($4::text IS NULL OR tenant_id=$4) AND ($5 OR NOT r4) AND service_code='card_publication_review' GROUP BY 1 ORDER BY 1`, [window.start, window.end, level, tenant, r4]))
    .map(row => ({status: row.status, count: row.count}));
  // Users: the day tables for one Beijing day, otherwise the hour rows; the same columns either way.
  const from = source === 'days' ? 'business_archive.security_audit_user_days' : 'business_archive.security_audit_user_hours';
  const when = source === 'days' ? `day=($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date AND $2::timestamptz>$1::timestamptz` : hourWindow;
  const dayOf = source === 'days' ? 'day' : `(hour AT TIME ZONE 'Asia/Shanghai')::date`;
  const users = await q<Record<string, number | string>>(db,
    `SELECT tenant_id,account_id,sum(cloud_count)::integer cloud_record_count,sum(publication_count)::integer publication_review_count,sum(rejected_count)::integer publication_rejected_count,
      sum(record_count)::integer record_count,sum(risk_count)::integer risk_count,count(DISTINCT ${dayOf})::integer active_days,max(last_time)::text last_detected_at,
      sum(input_count)::integer input_count,sum(output_count)::integer output_count,sum(unknown_count)::integer unknown_count,sum(realtime_count)::integer realtime_count
     FROM ${from} WHERE ${when} AND ($3::text IS NULL OR tenant_id=$3) AND ($4 OR NOT r4) GROUP BY tenant_id,account_id
     ORDER BY record_count DESC,risk_count DESC,tenant_id,account_id`, [window.start, window.end, tenant, r4]);
  const hits = new Map((await q<{tenant_id: string; account_id: string; n: number}>(db,
    `SELECT tenant_id,account_id,count(DISTINCT unit)::integer n FROM business_archive.security_audit_user_unit_hours
     WHERE ${hourWindow} AND ($3::text IS NULL OR tenant_id=$3) AND ($4 OR NOT r4) GROUP BY tenant_id,account_id`, [window.start, window.end, tenant, r4]))
    .map(row => [identity(row.tenant_id, row.account_id), row.n]));
  const labelFrom = source === 'days' ? 'business_archive.security_audit_user_label_days' : 'business_archive.security_audit_user_label_hours';
  const labelRows = await q<{tenant_id: string; account_id: string; label: string; n: number}>(db,
    `SELECT tenant_id,account_id,label,n FROM ${labelFrom} WHERE ${when} AND ($3::text IS NULL OR tenant_id=$3) AND ($4 OR NOT r4) ORDER BY first_time,first_id,first_ord`,
    [window.start, window.end, tenant, r4]);
  const labels = new Map<string, Map<string, number>>();
  for (const row of labelRows) {
    const key = identity(row.tenant_id, row.account_id), own = labels.get(key) ?? new Map<string, number>();
    own.set(row.label, (own.get(row.label) ?? 0) + row.n);
    labels.set(key, own);
  }
  const items = users.map(({realtime_count: _realtime, ...row}) => ({
    ...row, ...(scope.include_risk_profile ? {realtime_hit_count: hits.get(identity(row.tenant_id as string, row.account_id as string)) ?? 0} : {}),
    risk_rate: row.cloud_record_count ? (row.risk_count as number) / (row.cloud_record_count as number) : null,
    top_labels: top(labels.get(identity(row.tenant_id as string, row.account_id as string)) ?? new Map()),
  }));
  return {
    summary: {
      cloud_record_count: sum(overview, 'n', isCloud), publication_review_count: sum(overview, 'n', row => !isCloud(row)),
      publication_rejected_count: sum(overview, 'n', row => !isCloud(row) && row.pub_status === 'rejected'), linked_cloud_record_count: sum(overview, 'n', row => isLinked(row) && isCloud(row)),
      record_count: sum(overview, 'n', () => true), linked_count: sum(overview, 'n', isLinked), unlinked_count: sum(overview, 'n', row => !row.linked),
      participant_count: items.length, linked_risk_count: sum(overview, 'risk_n', isLinked),
    },
    publication_status, cloud_stages: stagesOf(overview).filter(stage => stage.id !== 'card'), stages: stagesOf(overview.filter(isLinked)), items, realtimeEligible: users.filter(row => (row.realtime_count as number) > 0).map(row => identity(row.tenant_id as string, row.account_id as string)),
  };
}
const everything = {page: 1, page_size: 100000, q: '', risk: 'all' as const};
/** What the tables answer for `window` equals what the direct read of the audit table answers, for the scope; `where` names the check in failures. */
export async function assertTablesEqualDirect(db: Database, scope: AuditScope, window: Window, source: 'hours' | 'days', where: string) {
  const period: AuditPeriod = {days: 1, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record', start_at: window.start, end_at: window.end};
  const direct: AuditUsers = await legacyReadAuditUsers(db, scope, period, everything);
  const expected = await expectedFromTables(db, scope, window, source);
  const name = `${where} ${JSON.stringify({scope, window, source})}`;
  const {risk_rate: _rate, ...summary} = direct.summary;
  assert.deepStrictEqual(expected.summary, summary, `summary of ${name}`);
  assert.deepStrictEqual(expected.publication_status, direct.publication_status, `publication_status of ${name}`);
  assert.deepStrictEqual(expected.cloud_stages, direct.cloud_stages, `cloud_stages of ${name}`);
  assert.deepStrictEqual(expected.stages, direct.stages, `stages of ${name}`);
  assert.deepStrictEqual(expected.items, direct.items, `items of ${name}`);
  // The list filtered to the users with realtime hits (HAVING of risk='realtime'): the users with an eligible record, which the hit count alone cannot tell.
  if (scope.include_risk_profile) {
    const realtime = await legacyReadAuditUsers(db, scope, period, {...everything, risk: 'realtime'});
    assert.deepStrictEqual(realtime.items.map(item => identity(item.tenant_id, item.account_id)), expected.items.map(item => identity(item.tenant_id as string, item.account_id as string)).filter(key => expected.realtimeEligible.includes(key)), `realtime users of ${name}`);
  }
  return expected.items.length;
}
