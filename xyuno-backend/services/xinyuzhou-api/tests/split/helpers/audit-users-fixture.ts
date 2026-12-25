import type {Database} from '../../../src/data/database.js';
import type {AuditPeriod, AuditScope, AuditUserFilter} from '../../../src/business/ports/security-audit.js';
import {auditInputServices, auditOutputServices} from '../../../src/shared/security-audit-results.js';
import {insertAuditRecords, type AuditRecordRow} from '../generators/audit-records.js';
/**
 * A fixed dataset for the user audit reads (PG9 design, U1): the same rows on every run, so the responses of the reads can be stored in a golden
 * file. Rows come from a small deterministic generator plus hand-written rows for the cases that matter: users with equal counts, labels that
 * tie, R4 records, publication reviews, unlinked records, realtime units seen in several hours and records outside the period.
 */
export const hourMs = 3600000, dayMs = 86400000;
/** 2026-11-01 00:00 China standard time. */
export const fixtureStart = Date.parse('2026-11-01T00:00:00+08:00');
export function fixturePeriod(startDay: number, days: number): AuditPeriod {
  const start = fixtureStart + startDay * dayMs;
  return {days, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record', start_at: new Date(start).toISOString(), end_at: new Date(start + days * dayMs).toISOString()};
}
export const fixtureScopes: Record<string, AuditScope> = {
  root: {superadmin: true},
  rootProfile: {superadmin: true, include_risk_profile: true},
  tenantA: {superadmin: false, tenant_id: 'tenant-a'},
  tenantAProfile: {superadmin: false, tenant_id: 'tenant-a', include_risk_profile: true},
  tenantB: {superadmin: false, tenant_id: 'tenant-b'},
  tenantBProfile: {superadmin: false, tenant_id: 'tenant-b', include_risk_profile: true},
  tenantEmpty: {superadmin: false, tenant_id: 'tenant-none', include_risk_profile: true},
};
export const filter = (page = 1, page_size = 25, q = '', risk: AuditUserFilter['risk'] = 'all'): AuditUserFilter => ({page, page_size, q, risk});
/** mulberry32: a 32-bit generator, so the fixture does not depend on Math.random. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const zw = '\u200b';
/** Labels that tie under localeCompare ('ads' and 'ads' + zero width space, 'café' in two Unicode forms) next to ordinary ones. */
export const fixtureLabels = ['色情', 'ads', 'ads' + zw, 'café', 'cafe\u0301', 'politics', 'violence', 'fraud', 'spam'];
const tenants = ['tenant-a', 'tenant-b', 'tenant-c'];
const accounts: [string, string][] = [
  ['tenant-a', 'acct-01'], ['tenant-a', 'acct-02'], ['tenant-a', 'acct-03'], ['tenant-a', 'acct-beta'], ['tenant-a', 'shared'], ['tenant-a', 'acct-05'],
  ['tenant-b', 'acct-08'], ['tenant-b', 'shared'], ['tenant-b', 'acct-09'], ['tenant-b', 'acct-10'],
  ['tenant-c', 'acct-12'], ['tenant-c', 'acct-13'],
];
export function fixtureRows(): AuditRecordRow[] {
  const next = random(20261226);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)];
  const rows: AuditRecordRow[] = [];
  const add = (fields: Partial<AuditRecordRow> & {request_time: string; service_code: string}) => {
    const id = 'u-' + String(rows.length).padStart(4, '0');
    rows.push({
      id, detection_request_id: 'det-' + id, bailian_request_id: null, data_id: null, provider_account_id: null, risk_level: null, labels: null, suggestion: null,
      content: null, scan_result: null, raw: {}, account_id: null, tenant_id: null, card_id: null, conversation_id: null, link_evidence: null, reconciled_to: null,
      ...fields,
    });
    return id;
  };
  // Times: whole fixture month and a few days on each side, with microseconds on some rows (max(request_time)::text keeps them).
  const time = () => {
    const day = Math.floor(next() * 36) - 3, hour = pick([0, 1, 7, 8, 15, 16, 17, 23]);
    const micros = next() < 0.2 ? String(Math.floor(next() * 1000)).padStart(3, '0') : '000';
    return new Date(fixtureStart + day * dayMs + hour * hourMs + Math.floor(next() * 3000) * 1000).toISOString().replace('Z', micros + 'Z');
  };
  const labelText = () => Array.from({length: 1 + Math.floor(next() * 3)}, () => pick(fixtureLabels)).join(',');
  const owner = () => pick(accounts);
  for (let index = 0; index < 220; index++) {
    const [tenant, account] = owner();
    const roll = next();
    if (roll < 0.34) {
      // Cloud history record: risk by the cloud level, labels in the text column.
      const level = pick(['high', 'medium', 'low', 'none', 'high', null]);
      add({
        service_code: pick([...auditInputServices, ...auditOutputServices, 'unknown_service']), request_time: time(), risk_level: level, labels: level && level !== 'none' ? labelText() : null,
        raw: {source: 'provider_history'}, account_id: account, tenant_id: tenant,
      });
    } else if (roll < 0.62) {
      // Realtime guardrail record: R scale, direction in raw, unit by message, request or record.
      const direction = pick(['input', 'output']);
      const messageKind = next();
      add({
        service_code: pick(direction === 'input' ? auditInputServices : auditOutputServices), request_time: time(), risk_level: pick(['R0', 'R1', 'R2', 'R3', 'R4', 'high', null]),
        raw: {
          source: 'realtime_guardrail', direction, input_attribution: direction === 'input' ? 'current_user' : 'model_output', content_source: direction === 'input' ? 'current_user' : 'model_output',
          ...(messageKind < 0.5 ? {request_id: 'req-' + Math.floor(next() * 12)} : {}),
          ...(next() < 0.1 ? {related_account_id: 'someone-else'} : {}), ...(next() < 0.08 ? {provenance: {kind: 'synthetic'}} : {}),
        },
        account_id: account, tenant_id: tenant, conversation_id: messageKind < 0.3 ? 'conv-' + Math.floor(next() * 5) : null,
        link_evidence: {direction: next() < 0.9 ? direction : 'sideways', ...(messageKind < 0.3 ? {message_id: 'msg-' + Math.floor(next() * 8)} : {})},
      });
    } else if (roll < 0.74) {
      add({
        service_code: 'card_publication_review', request_time: time(), raw: {source: 'card_publication', status: pick(['approved', 'rejected', 'rejected', 'pending', undefined, 5])},
        account_id: account, tenant_id: tenant,
      });
    } else if (roll < 0.82) {
      add({
        service_code: pick(auditInputServices), request_time: time(), risk_level: pick(['R1', 'R2', 'R3', 'R4']), labels: labelText(),
        raw: {source: 'frozen_work_moderation', status: 'detected', modality: pick(['text', 'image'])}, account_id: account, tenant_id: tenant,
      });
    } else if (roll < 0.88) {
      // Not a user-audit record at all: routing and coverage rows, test data.
      add({
        service_code: pick(auditInputServices), request_time: time(), risk_level: 'high', labels: labelText(),
        raw: pick([{source: 'case_moderation_routing'}, {source: 'frozen_work_coverage'}, {source: 'provider_history', excluded_test_data: true}, {source: 'provider_history', excluded_test_data: 'true'}]),
        account_id: account, tenant_id: tenant,
      });
    } else {
      // Unlinked records: no account, empty account, an account without a tenant, a tenant without an account.
      const variant = pick([0, 1, 2, 3]);
      add({
        service_code: pick([...auditInputServices, 'card_publication_review']), request_time: time(), risk_level: pick(['high', 'R2', null]), labels: labelText(),
        raw: {source: 'provider_history', ...(variant === 0 ? {status: 'approved'} : {})},
        account_id: [null, '', account, null][variant], tenant_id: [null, tenant, null, tenant][variant],
      });
    }
  }
  const at = (day: number, hour: number, minute = 0) => new Date(fixtureStart + day * dayMs + hour * hourMs + minute * 60000).toISOString();
  // Users with equal counts, to pin the order by tenant and account; the same account name in two tenants.
  for (const [tenant, account] of [['tenant-b', 'tie-b'], ['tenant-a', 'tie-a'], ['tenant-a', 'tie-b'], ['tenant-c', 'tie-a']]) {
    for (let k = 0; k < 3; k++) add({service_code: auditInputServices[0], request_time: at(10 + k, 3), risk_level: 'high', labels: 'political', raw: {source: 'provider_history'}, account_id: account, tenant_id: tenant});
  }
  // A user with more than five labels, with counts that tie and labels that tie under localeCompare.
  for (const [k, labels] of ['ads', 'ads' + zw, 'café', 'cafe\u0301', '色情', 'fraud', 'spam', '色情,fraud', 'violence,fraud', 'politics'].entries())
    add({service_code: auditInputServices[0], request_time: at(5 + (k % 3), 4, k), risk_level: 'medium', labels, raw: {source: 'provider_history'}, account_id: 'labels-user', tenant_id: 'tenant-a'});
  // A user who only has R4 records (hidden from a tenant role without risk review), and one with R4 and a normal record.
  add({service_code: auditInputServices[0], request_time: at(8, 5), risk_level: 'R4', raw: {source: 'realtime_guardrail', direction: 'input', input_attribution: 'current_user', content_source: 'current_user', request_id: 'r4-1'}, account_id: 'r4-only', tenant_id: 'tenant-a', link_evidence: {direction: 'input'}});
  add({service_code: auditInputServices[0], request_time: at(9, 5), risk_level: 'R4', raw: {source: 'realtime_guardrail', direction: 'input', input_attribution: 'current_user', content_source: 'current_user', request_id: 'r4-2'}, account_id: 'r4-mixed', tenant_id: 'tenant-b', link_evidence: {direction: 'input'}});
  add({service_code: auditInputServices[0], request_time: at(9, 6), risk_level: 'high', labels: 'fraud', raw: {source: 'provider_history'}, account_id: 'r4-mixed', tenant_id: 'tenant-b'});
  // One realtime unit seen in two hours and on two days (the same message), plus another record of the same request.
  for (const [day, hour] of [[12, 2], [12, 3], [13, 2]]) add({
    service_code: auditInputServices[0], request_time: at(day, hour), risk_level: 'R2',
    raw: {source: 'realtime_guardrail', direction: 'input', input_attribution: 'current_user', content_source: 'current_user', request_id: 'req-shared'},
    account_id: 'unit-user', tenant_id: 'tenant-a', conversation_id: 'conv-unit', link_evidence: {direction: 'input', message_id: 'msg-unit'},
  });
  // Publication statuses: missing, non-string, empty, 'unknown' literally.
  for (const [k, status] of [[0, undefined], [1, 7], [2, ''], [3, 'unknown'], [4, null], [5, true]] as const)
    add({service_code: 'card_publication_review', request_time: at(14, k), raw: {source: 'card_publication', ...(status === undefined ? {} : {status})}, account_id: 'publisher-' + (k % 2), tenant_id: 'tenant-a'});
  // Records reconciled to another record are not counted anywhere.
  const base = add({service_code: auditInputServices[0], request_time: at(15, 1), risk_level: 'high', labels: 'fraud', raw: {source: 'provider_history'}, account_id: 'recon-user', tenant_id: 'tenant-a'});
  add({service_code: auditInputServices[0], request_time: at(15, 1), risk_level: 'high', labels: 'fraud', raw: {source: 'provider_history'}, account_id: 'recon-user', tenant_id: 'tenant-a', reconciled_to: base});
  // Recent unlinked records of equal time, for the order by time and id.
  for (let k = 0; k < 10; k++) add({service_code: auditInputServices[k % 2], request_time: at(29, 20), risk_level: 'high', raw: {source: 'provider_history'}});
  return rows;
}
/** The settings the trend flags read: the synced range starts on day 2 and ends in the middle of day 27. */
export async function loadUserAuditFixture(db: Database, rows: readonly AuditRecordRow[] = fixtureRows()) {
  await insertAuditRecords(db, rows);
  await db.query('UPDATE business_archive.security_audit_settings SET start_at=$1::timestamptz,watermark=$2::timestamptz WHERE singleton',
    [new Date(fixtureStart + 2 * dayMs).toISOString(), new Date(fixtureStart + 27 * dayMs + 12 * hourMs).toISOString()]);
}
export const fixtureTenants = tenants;
