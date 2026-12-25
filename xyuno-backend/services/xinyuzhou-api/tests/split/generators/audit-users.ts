import * as fc from 'fast-check';
import type {AuditPeriod, AuditScope, AuditUserFilter} from '../../../src/business/ports/security-audit.js';
import {auditInputServices, auditOutputServices, auditRequestStage} from '../../../src/shared/security-audit-results.js';
import {auditScanResult, type AuditRecordRow} from './audit-records.js';
import {dayMs, fixturePeriod, fixtureStart, hourMs} from '../helpers/audit-users-fixture.js';
/**
 * Generators for the user audit reads (PG9 design, section 6.1). The audit record generator of audit-records.ts is written for the dashboard; the
 * user audit judges five things differently from it (design section 2), and this one produces records on each side of each difference:
 *  - association: account_id '' with a tenant (linked for users, not for the dashboard) and an account without a tenant (the other way round);
 *  - risk: realtime records with cloud levels, work detections and publication reviews with R or cloud levels;
 *  - stage: realtime records whose raw.direction disagrees with the stage of their service code;
 *  - labels: the labels text column with repeated, empty, trimmed and localeCompare-equal labels, and results inside scan_result;
 *  - unique users: linked publication reviews (counted as participants by the user audit, not by the dashboard).
 * Besides: publication statuses missing or not a string, one realtime unit seen in several hours and days, users whose records of a day are all
 * R4, test data and routing records, reconciled records, and times on both sides of Beijing midnight, of the period and of the comparison windows.
 */
const zw = '\u200b';
export const userAuditLabelTexts = [
  '色情', 'ads', 'ads' + zw, 'ads,ads', 'ads, ads ,色情', 'café', 'cafe\u0301', 'café,cafe\u0301', 'none', 'Normal,fraud', ' fraud ', 'fraud,fraud,spam', ',', '',
  '[{"label":"sexual","level":"high"}]', 'politics,violence,fraud,spam,ads,色情',
];
const accounts = ['acct-1', 'acct-2', 'acct-3', 'shared', ''] as const;
const tenants = ['tenant-a', 'tenant-b'] as const;
const owner = fc.record({
  account: fc.constantFrom<string | null>(...accounts, null, 'acct-1', 'acct-1', 'acct-2', 'shared'),
  tenant: fc.constantFrom<string | null>(...tenants, tenants[0], tenants[0], null),
});
/** Hours of a day (Beijing) where records cluster: Beijing midnight, its neighbours, the UTC day change at Beijing 8:00 and the end of the day. */
const hourChoices = [0, 0, 1, 7, 8, 9, 12, 23];
const offsetChoices = [0, 0, 1, 1000, 1800000, 3599999];
const publicationStatus = fc.constantFrom<unknown>('approved', 'rejected', 'rejected', 'pending', undefined, 7, null, true, '', 'unknown', {state: 'rejected'});
export interface UserAuditScenario {
  startDay: number; days: number;
  rows: AuditRecordRow[];
  scope: AuditScope; filter: AuditUserFilter;
  /** Where the synced range of the settings starts and ends, in days from the period start. */
  covered: {from: number; to: number};
}
type Kind = 'cloud' | 'realtime' | 'work' | 'publication' | 'noise' | 'unlinked';
const kind: fc.Arbitrary<Kind> = fc.oneof(
  {weight: 8, arbitrary: fc.constant('cloud' as const)}, {weight: 9, arbitrary: fc.constant('realtime' as const)}, {weight: 3, arbitrary: fc.constant('work' as const)},
  {weight: 4, arbitrary: fc.constant('publication' as const)}, {weight: 2, arbitrary: fc.constant('noise' as const)}, {weight: 3, arbitrary: fc.constant('unlinked' as const)},
);
const rowSpec = fc.record({
  kind, owner, slot: fc.record({zone: fc.nat(9), pos: fc.nat(1000), hour: fc.nat(hourChoices.length - 1), offset: fc.nat(offsetChoices.length - 1)}),
  level: fc.nat(1000), labels: fc.nat(userAuditLabelTexts.length - 1), scan: auditScanResult, status: publicationStatus,
  direction: fc.constantFrom('input', 'output'), mismatch: fc.boolean(), unit: fc.nat(3), unitKind: fc.nat(2), reconcile: fc.oneof({weight: 11, arbitrary: fc.constant<number | null>(null)}, {weight: 1, arbitrary: fc.nat()}),
  noise: fc.constantFrom<Record<string, unknown>>({source: 'case_moderation_routing'}, {source: 'frozen_work_coverage'}, {source: 'provider_history', excluded_test_data: true}, {source: 'provider_history', excluded_test_data: 'true'}, {source: 'provider_history', excluded_test_data: false}),
  attribution: fc.constantFrom(true, true, true, false), related: fc.constantFrom<string | undefined>(undefined, undefined, 'someone-else'), synthetic: fc.boolean(),
});
type Spec = typeof rowSpec extends fc.Arbitrary<infer T> ? T : never;
const cloudLevels = ['high', 'medium', 'low', 'none', null, 'high'];
const realtimeLevels = ['R0', 'R1', 'R2', 'R3', 'R4', 'R4', 'high', 'medium', 'low', null];
const workLevels = ['R1', 'R2', 'R3', 'R4'];
function toRow(spec: Spec, index: number, start: number, days: number): AuditRecordRow {
  // Most records lie inside the period; some in the 15 days before it (the comparison windows of the summary reach back that far), a few after its end.
  const day = (slot: Spec['slot']) => slot.zone < 7 ? slot.pos % days : slot.zone < 9 ? -1 - slot.pos % 15 : days + slot.pos % 2;
  const time = (slot: Spec['slot']) => new Date(start + day(slot) * dayMs + hourChoices[slot.hour] * hourMs + offsetChoices[slot.offset]).toISOString();
  const id = 'ua-' + String(index).padStart(3, '0');
  const base: AuditRecordRow = {
    id, detection_request_id: 'det-' + id, service_code: auditInputServices[0], bailian_request_id: null, data_id: null, provider_account_id: null,
    request_time: time(spec.slot), risk_level: null, labels: null, suggestion: null, content: null, scan_result: null, raw: {},
    account_id: spec.owner.account, tenant_id: spec.owner.tenant, card_id: null, conversation_id: null, link_evidence: null, reconciled_to: null,
  };
  const label = userAuditLabelTexts[spec.labels];
  switch (spec.kind) {
    case 'cloud':
      return {...base, service_code: [...auditInputServices, ...auditOutputServices, 'unknown_service'][spec.level % (auditInputServices.length + auditOutputServices.length + 1)],
        risk_level: cloudLevels[spec.level % cloudLevels.length], labels: label, scan_result: spec.scan, raw: {source: 'provider_history'}};
    case 'realtime': {
      const direction = spec.direction, services = direction === 'input' ? auditInputServices : auditOutputServices, other = direction === 'input' ? auditOutputServices : auditInputServices;
      // A mismatching record keeps the direction in raw but carries the service code of the other stage.
      const service = (spec.mismatch ? other : services)[spec.level % (spec.mismatch ? other : services).length];
      const withMessage = spec.unitKind === 0, withRequest = spec.unitKind === 1;
      return {...base, service_code: service, risk_level: realtimeLevels[spec.level % realtimeLevels.length], labels: label, scan_result: spec.scan,
        raw: {
          source: 'realtime_guardrail', direction, status: 'detected', modality: 'text',
          input_attribution: spec.attribution ? (direction === 'input' ? 'current_user' : 'model_output') : 'other', content_source: direction === 'input' ? 'current_user' : 'model_output',
          ...(withRequest ? {request_id: 'req-' + spec.unit} : {}), ...(spec.related ? {related_account_id: spec.related} : {}), ...(spec.synthetic && spec.level % 5 === 0 ? {provenance: {kind: 'synthetic'}} : {}),
        },
        conversation_id: withMessage ? 'conv-' + (spec.unit % 2) : null, link_evidence: {direction: spec.level % 7 === 0 ? 'sideways' : direction, ...(withMessage ? {message_id: 'msg-' + spec.unit} : {})}};
    }
    case 'work':
      return {...base, risk_level: workLevels[spec.level % workLevels.length], labels: label, scan_result: spec.scan,
        raw: {source: 'frozen_work_moderation', status: 'detected', modality: spec.level % 2 ? 'text' : 'image'}};
    case 'publication':
      return {...base, service_code: 'card_publication_review', risk_level: spec.level % 3 === 0 ? 'high' : null, labels: spec.level % 3 === 0 ? label : null,
        raw: {source: 'card_publication', ...(spec.status === undefined ? {} : {status: spec.status})}};
    case 'noise':
      return {...base, risk_level: 'high', labels: label, raw: spec.noise};
    case 'unlinked':
      return {...base, service_code: spec.level % 4 === 0 ? 'card_publication_review' : auditInputServices[0], risk_level: cloudLevels[spec.level % cloudLevels.length], labels: label,
        raw: {source: 'provider_history', ...(spec.level % 4 === 0 ? {status: 'approved'} : {})}, account_id: spec.level % 2 ? null : base.account_id, tenant_id: spec.level % 3 ? null : base.tenant_id};
  }
}
const scope: fc.Arbitrary<AuditScope> = fc.oneof(
  fc.record({superadmin: fc.constant(true), include_risk_profile: fc.boolean()}),
  fc.record({superadmin: fc.constant(false), tenant_id: fc.constantFrom(...tenants), include_risk_profile: fc.boolean()}),
);
const userFilter: fc.Arbitrary<AuditUserFilter> = fc.record({
  page: fc.oneof({weight: 4, arbitrary: fc.constant(1)}, {weight: 2, arbitrary: fc.integer({min: 2, max: 4})}, {weight: 1, arbitrary: fc.constant(50)}),
  page_size: fc.constantFrom(1, 2, 3, 5, 25),
  q: fc.constantFrom('', '', '', 'acct', 'ACCT-1', 'shared', 'nobody', '-'),
  risk: fc.constantFrom<AuditUserFilter['risk']>('all', 'all', 'risk', 'realtime'),
});
/** One scenario: an aligned period of 1 to 30 days, records on both sides of its edges, a permission scope, a filter and the synced range of the settings. */
export const userAuditScenario: fc.Arbitrary<UserAuditScenario> = fc.record({
  startDay: fc.integer({min: 16, max: 20}), days: fc.constantFrom(1, 1, 2, 7, 7, 30),
  specs: fc.array(rowSpec, {minLength: 20, maxLength: 80}), scope, filter: userFilter,
  covered: fc.record({from: fc.integer({min: -20, max: 3}), to: fc.integer({min: 0, max: 40})}),
}).map(({startDay, days, specs, ...rest}) => {
  const start = fixtureStart + startDay * dayMs;
  const rows = specs.map((spec, index) => toRow(spec, index, start, days));
  // reconciled_to points at an earlier row, like the sync that links a record to its provider copy.
  specs.forEach((spec, index) => { if (spec.reconcile !== null && index > 0) rows[index].reconciled_to = rows[spec.reconcile % index].id; });
  return {startDay, days, rows, ...rest};
});
export const userAuditPeriod = (s: Pick<UserAuditScenario, 'startDay' | 'days'>): AuditPeriod => fixturePeriod(s.startDay, s.days);
/** The synced range written to the settings (days from the period start, as the scenario says). */
export const userAuditCoverage = (s: UserAuditScenario) => ({
  start_at: new Date(fixtureStart + (s.startDay + s.covered.from) * dayMs).toISOString(), watermark: new Date(fixtureStart + (s.startDay + s.covered.to) * dayMs).toISOString(),
});
// ---- What the generated rows contain ----
export interface UserAuditFeatures {
  /** account_id '' with a tenant: a user for the user audit, not linked for the dashboard. */
  emptyAccountWithTenant: number;
  /** account without tenant: linked for the dashboard, not for the user audit. */
  accountWithoutTenant: number;
  realtimeWithCloudLevel: number; workWithRLevel: number; publicationWithCloudLevel: number;
  /** realtime record whose direction in raw differs from the stage of its service code. */
  stageMismatch: number;
  repeatedLabelInRecord: number; labelTie: number; labelNoise: number; scanResultLabels: number;
  linkedPublication: number; publicationStatusMissing: number; publicationStatusNotString: number;
  /** a realtime unit (message or request) that appears in more than one hour. */
  unitInSeveralHours: number; unitInSeveralDays: number;
  /** (tenant, account, Beijing day) whose records are all R4. */
  r4OnlyUserDays: number;
  testDataOrRouting: number; reconciled: number;
  /** records before the period (inside the comparison windows or further back) and after its end. */
  beforePeriod: number; afterPeriod: number;
}
export const emptyFeatures = (): UserAuditFeatures => ({
  emptyAccountWithTenant: 0, accountWithoutTenant: 0, realtimeWithCloudLevel: 0, workWithRLevel: 0, publicationWithCloudLevel: 0, stageMismatch: 0,
  repeatedLabelInRecord: 0, labelTie: 0, labelNoise: 0, scanResultLabels: 0, linkedPublication: 0, publicationStatusMissing: 0, publicationStatusNotString: 0,
  unitInSeveralHours: 0, unitInSeveralDays: 0, r4OnlyUserDays: 0, testDataOrRouting: 0, reconciled: 0, beforePeriod: 0, afterPeriod: 0,
});
const beijingDay = (iso: string) => new Date(Date.parse(iso) + 8 * hourMs).toISOString().slice(0, 10);
export function userAuditFeatures(s: UserAuditScenario, into: UserAuditFeatures = emptyFeatures()): UserAuditFeatures {
  const period = userAuditPeriod(s), start = Date.parse(period.start_at), end = Date.parse(period.end_at);
  const units = new Map<string, {hours: Set<number>; days: Set<string>}>();
  const userDays = new Map<string, boolean>();
  for (const row of s.rows) {
    const time = Date.parse(row.request_time), raw = row.raw, source = raw.source;
    if (row.account_id === '' && row.tenant_id !== null) into.emptyAccountWithTenant++;
    if (row.account_id !== null && row.account_id !== '' && row.tenant_id === null) into.accountWithoutTenant++;
    const cloudLevel = ['high', 'medium', 'low'].includes(row.risk_level ?? '');
    if (source === 'realtime_guardrail' && cloudLevel) into.realtimeWithCloudLevel++;
    if (source === 'frozen_work_moderation' && /^R[1-4]$/.test(row.risk_level ?? '')) into.workWithRLevel++;
    if (row.service_code === 'card_publication_review' && cloudLevel) into.publicationWithCloudLevel++;
    if (source === 'realtime_guardrail' && raw.direction !== auditRequestStage(row.service_code)) into.stageMismatch++;
    const tokens = (row.labels ?? '').split(',');
    if (new Set(tokens.map(token => token.trim()).filter(Boolean)).size < tokens.map(token => token.trim()).filter(Boolean).length) into.repeatedLabelInRecord++;
    const clean = [...new Set(tokens.map(token => token.trim()).filter(token => token && !['none', 'normal', 'nonlabel'].includes(token.toLowerCase())))];
    if (clean.some((a, i) => clean.some((b, j) => i < j && a !== b && a.localeCompare(b) === 0))) into.labelTie++;
    if (tokens.some(token => ['none', 'normal'].includes(token.trim().toLowerCase()) || token.trim() === '')) into.labelNoise++;
    if (row.scan_result && /Label/i.test(row.scan_result)) into.scanResultLabels++;
    if (row.service_code === 'card_publication_review' && row.account_id && row.tenant_id) into.linkedPublication++;
    if (row.service_code === 'card_publication_review' && source === 'card_publication') {
      if (!('status' in raw)) into.publicationStatusMissing++;
      else if (typeof raw.status !== 'string') into.publicationStatusNotString++;
    }
    if (['case_moderation_routing', 'frozen_work_coverage'].includes(source as string) || raw.excluded_test_data === true || raw.excluded_test_data === 'true') into.testDataOrRouting++;
    if (row.reconciled_to) into.reconciled++;
    if (time < start) into.beforePeriod++;
    if (time >= end) into.afterPeriod++;
    if (source === 'realtime_guardrail' && row.account_id && row.tenant_id) {
      const message = row.conversation_id && (row.link_evidence as {message_id?: string} | null)?.message_id;
      const key = JSON.stringify(message ? ['message', row.conversation_id, message] : raw.request_id ? ['request', raw.request_id] : ['record', row.id]);
      const unit = units.get(key) ?? {hours: new Set(), days: new Set()};
      unit.hours.add(Math.floor(time / hourMs)); unit.days.add(beijingDay(row.request_time));
      units.set(key, unit);
    }
    if (row.account_id && row.tenant_id) {
      const key = JSON.stringify([row.tenant_id, row.account_id, beijingDay(row.request_time)]);
      userDays.set(key, (userDays.get(key) ?? true) && row.risk_level === 'R4');
    }
  }
  for (const unit of units.values()) { if (unit.hours.size > 1) into.unitInSeveralHours++; if (unit.days.size > 1) into.unitInSeveralDays++; }
  for (const onlyR4 of userDays.values()) if (onlyR4) into.r4OnlyUserDays++;
  return into;
}
