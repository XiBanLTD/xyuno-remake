import * as fc from 'fast-check';
import type {Database} from '../../../src/data/database.js';
import type {
  AuditDashboardFilter, AuditDashboardRecordFilter, AuditDimension, AuditScenario, AuditScope,
} from '../../../src/business/ports/security-audit.js';
import {auditDimensions, auditInputServices, auditOutputServices} from '../../../src/shared/security-audit-results.js';
import {dashboardRiskCategories} from '../../../src/shared/security-audit-categories.js';

/**
 * Generators for business_archive.security_audit_records rows, dashboard filters, permission scopes and projection-state marks.
 * Value sets come from the code that reads them: src/data/security-audit/dashboard-filter.ts (source/risk/stage rules),
 * src/shared/security-audit-results.ts (scan_result and label parsing), src/api/security-audit/admin.ts (query parameters),
 * src/business/security-audit/service.ts (scope and validation) and migration 0017 (column definitions).
 */

// ---- Value sets ----

/** raw.source: realtime_guardrail, frozen_work_moderation/coverage and case_moderation_routing are read by dashboard-filter.ts,
 * data/security-audit/repository.ts and metrics.ts; provider_history is the cloud sync source (reconciliation.ts); undefined = key missing. */
export const auditSources = ['realtime_guardrail', 'frozen_work_moderation', 'frozen_work_coverage', 'case_moderation_routing', 'provider_history', undefined] as const;
/** service_code: input/output come from @xinyuzhou/contracts; card_publication_review and card_security_check are read in repository.ts. */
export const auditServiceCodes = {
  input: auditInputServices,
  output: auditOutputServices,
  card: ['card_publication_review', 'card_security_check'],
  unknown: ['unknown_service', 'image_moderation_check'],
} as const;
/** risk_level: R-scale (realtime/work detection), high/medium/low/none (cloud), S-scale (results-evidence parser); null = absent. */
export const auditRiskLevels = ['R0', 'R1', 'R2', 'R3', 'R4', 'high', 'medium', 'low', 'none', 'S0', 'S1', 'S2', 'S3', 'S4', null] as const;
export const auditTenants = ['tenant-a', 'tenant-b', 'tenant-c'] as const;
export const auditSourceFilters = ['all', 'realtime', 'cloud', 'card'] as const;
export const auditScenarios: readonly AuditScenario[] = ['all', 'input', 'output', 'card'];
export const auditMetrics = ['total', 'risk'] as const;
export const auditDimensionIds: readonly AuditDimension[] = ['all', ...auditDimensions.map(item => item.id)];
export const auditRiskCategoryIds = dashboardRiskCategories.map(item => item.id);
/** Strings used for raw.model_id/model_version/policy_ref/policy_version and for the matching filter values. */
export const auditMatchKeys = ['model_id', 'model_version', 'policy_ref', 'policy_version'] as const;
type MatchKey = typeof auditMatchKeys[number];
const matchStrings: Record<MatchKey, readonly string[]> = {
  model_id: ['m-1', 'm-2'], model_version: ['v1', 'v2'], policy_ref: ['p-1', 'p-2'], policy_version: ['1', '2'],
};
/** Values that String(raw[key]) can produce from a number, boolean or object value. */
const matchCoerced = ['1', '2', 'true', 'false', '[object Object]'] as const;

export type ProjectionState = 'projected' | 'unprojected' | 'stale_revision' | 'stale_version';
export const projectionStates: readonly ProjectionState[] = ['projected', 'unprojected', 'stale_revision', 'stale_version'];

/** Default period: 30 China-standard-time days. */
export const defaultAuditPeriod = {start_at: '2026-01-01T00:00:00+08:00', days: 30} as const;

export interface AuditRecordRow {
  id: string; detection_request_id: string; service_code: string; bailian_request_id: string | null; data_id: string | null;
  provider_account_id: string | null; request_time: string; risk_level: string | null; labels: string | null; suggestion: string | null;
  content: string | null; scan_result: string | null; raw: Record<string, unknown>;
  account_id: string | null; tenant_id: string | null; card_id: string | null; conversation_id: string | null;
  link_evidence: Record<string, unknown> | null; reconciled_to: string | null;
}
export interface AuditDataset {
  rows: AuditRecordRow[];
  /** One mark per row id. This task only produces the marks; later tasks write them into the index tables. */
  projection_states: Record<string, ProjectionState>;
}
export interface AuditDatasetOptions {
  minLength?: number;
  /** Rows per dataset; 200 keeps 100 property runs within minutes. */
  maxLength?: number;
  period?: {start_at: string; days: number};
  idPrefix?: string;
}

// ---- scan_result / labels ----

const labelPool = [
  ...new Set([...dashboardRiskCategories.flatMap(item => item.labels), 'ad', 'contraband', 'nonlabel', 'normal', 'none', 'unlisted_label']),
];
const label = fc.constantFrom(...labelPool);
const resultLevel = fc.constantFrom('high', 'medium', 'low', 'none', 'S0', 'S1', 'S2', 'S3', 'S4', 'unrecognized');
const maybeLevel = fc.option(resultLevel, {nil: undefined});
const resultItem = fc.record({Label: label, Level: maybeLevel});
const resultList = fc.array(resultItem, {maxLength: 3});
const detailEntry = fc.record({
  Type: fc.constantFrom(...auditDimensions.map(item => item.id), 'unlisted_type'), Level: maybeLevel, Result: resultList,
});
const lowerKeys = (value: unknown): unknown => Array.isArray(value) ? value.map(lowerKeys)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key[0].toLowerCase() + key.slice(1), lowerKeys(item)]))
    : value;

const scanBodies: fc.Arbitrary<Record<string, unknown>>[] = [
  // GetScanResult / MultiModalGuard Detail[]
  fc.record({Detail: fc.array(detailEntry, {maxLength: 4}), RiskLevel: maybeLevel}),
  // legacy Result + RiskLevel
  fc.record({Result: resultList, RiskLevel: maybeLevel}),
  // Attack / Sensitive / MaliciousUrl fields
  fc.record({
    AttackLevel: maybeLevel, AttackResult: resultList, SensitiveLevel: maybeLevel, SensitiveResult: resultList,
    MaliciousUrlLevel: maybeLevel, MaliciousUrlResult: resultList,
  }),
];
const structuredScan = fc.record({body: fc.oneof(...scanBodies), wrapped: fc.boolean(), camel: fc.boolean()}).map(({body, wrapped, camel}) => {
  const value = wrapped ? {Code: 200, Data: body} : body;
  return JSON.stringify(camel ? lowerKeys(value) : value);
});
/** scan_result is a text column: structured JSON, invalid JSON, JSON that is not an object, or null. */
export const auditScanResult: fc.Arbitrary<string | null> = fc.oneof(
  {weight: 6, arbitrary: structuredScan},
  {weight: 1, arbitrary: fc.constantFrom('{not json', '[1,2', 'Result:')},
  {weight: 1, arbitrary: fc.constantFrom('[]', '[1,2,3]', '"text"', '42', 'true', 'null')},
  {weight: 2, arbitrary: fc.constant(null)},
);

const labelNames = fc.array(label, {maxLength: 3});
const labelLevelKeys = ['riskLevel', 'RiskLevel', 'level', 'Level'] as const;
const labelNameKeys = ['label', 'Label'] as const;
/** labels is a text column: comma separated, JSON string array, JSON object array with various level keys, invalid JSON, or null. */
export const auditLabels: fc.Arbitrary<string | null> = fc.oneof(
  {weight: 3, arbitrary: labelNames.map(items => items.join(','))},
  {weight: 1, arbitrary: labelNames.map(items => items.join(' , '))},
  {weight: 2, arbitrary: labelNames.map(items => JSON.stringify(items))},
  {
    weight: 3,
    arbitrary: fc.array(fc.record({
      levelKey: fc.constantFrom(...labelLevelKeys), nameKey: fc.constantFrom(...labelNameKeys),
      level: fc.constantFrom('high', 'medium', 'low', 'none', 'R1', 'R2', 'R3', 'R4', 'S0', 'S1', 'S4', 'unrecognized'), name: label,
    }), {maxLength: 3}).map(items => JSON.stringify(items.map(item => ({[item.nameKey]: item.name, [item.levelKey]: item.level})))),
  },
  {weight: 1, arbitrary: fc.constantFrom('{"label":"sexual","level":"high"}', '[{"label":', '{bad', '[', '')},
  {weight: 2, arbitrary: fc.constant(null)},
);

// ---- raw ----

const typedValue = (strings: readonly string[]) => fc.oneof(
  {weight: 4, arbitrary: fc.constantFrom(...strings)},
  {weight: 1, arbitrary: fc.constantFrom(1, 2)},
  {weight: 1, arbitrary: fc.boolean()},
  {weight: 1, arbitrary: fc.constantFrom(...strings).map(id => ({id}))},
  {weight: 1, arbitrary: fc.constant(undefined)},
);
const rawArbitrary: fc.Arbitrary<Record<string, unknown>> = fc.record({
  source: fc.constantFrom(...auditSources),
  direction: fc.constantFrom('input', 'output', 'card', 'sideways', undefined),
  status: fc.constantFrom('detected', 'not_checked', 'unconfirmed', 'passed', undefined),
  failure_reason: fc.constantFrom(undefined, '', 'policy_off', 'moderation_timeout', 'provider_error'),
  modality: fc.constantFrom('text', 'image', undefined),
  mode: fc.constantFrom('enforce', 'observe', undefined),
  excluded_test_data: fc.constantFrom(undefined, undefined, undefined, true, 'true', false),
  provenance: fc.constantFrom(undefined, undefined, {kind: 'synthetic'}, {kind: 'historical_snapshot'}),
  model_id: typedValue(matchStrings.model_id),
  model_version: typedValue(matchStrings.model_version),
  policy_ref: typedValue(matchStrings.policy_ref),
  policy_version: typedValue(matchStrings.policy_version),
  Data: fc.option(fc.record({Detail: fc.array(detailEntry, {maxLength: 2}), Labels: fc.option(labelNames.map(items => items.join(',')), {nil: undefined})}), {freq: 6, nil: undefined}),
}).map(compact);

function compact<T>(value: T): T {
  // Drops undefined keys the way the jsonb column would, so rows equal what the database stores.
  return JSON.parse(JSON.stringify(value));
}

// ---- rows ----

function rowFields(period: {start_at: string; days: number}) {
  const startMs = Date.parse(period.start_at);
  if (!Number.isFinite(startMs) || !Number.isInteger(period.days) || period.days < 1) throw new Error('Invalid audit period');
  const lastSecond = period.days * 86400 - 1;
  const offset = fc.oneof(
    {weight: 10, arbitrary: fc.integer({min: 0, max: lastSecond})},
    {weight: 1, arbitrary: fc.constantFrom(0, lastSecond)},
  );
  const nullable = <T>(values: readonly T[]) => fc.constantFrom<(T | null)[]>(...values, null);
  return fc.record({
    service_code: fc.oneof(
      {weight: 3, arbitrary: fc.constantFrom(...auditServiceCodes.input)},
      {weight: 3, arbitrary: fc.constantFrom(...auditServiceCodes.output)},
      {weight: 2, arbitrary: fc.constantFrom(...auditServiceCodes.card)},
      {weight: 1, arbitrary: fc.constantFrom(...auditServiceCodes.unknown)},
    ),
    offset,
    risk_level: fc.constantFrom(...auditRiskLevels),
    labels: auditLabels,
    scan_result: auditScanResult,
    suggestion: nullable(['block', 'review', 'pass']),
    content: nullable(['', 'hello', '你好，世界', 'x'.repeat(40)]),
    raw: rawArbitrary,
    tenant_id: nullable(auditTenants),
    account_id: nullable(['acct-1', 'acct-2', 'acct-3', 'acct-4']),
    card_id: nullable(['card-1', 'card-2']),
    conversation_id: nullable(['conv-1', 'conv-2', 'conv-3']),
    bailian_request_id: nullable(['bl-1', 'bl-2', 'bl-3']),
    data_id: nullable(['data-1', 'data-2']),
    provider_account_id: nullable(['prov-1', 'prov-2']),
    link_evidence: fc.option(fc.record({
      direction: fc.constantFrom('input', 'output', 'card'), case_id: fc.constantFrom('case-1', 'case-2'), attempt_id: fc.constantFrom('attempt-1', 'attempt-2'),
    }), {freq: 3, nil: null}),
  }).map(fields => ({...fields, request_time: new Date(startMs + fields.offset * 1000).toISOString()}));
}

/** Datasets of up to maxLength rows with unique ids. reconciled_to points at an earlier row of the same dataset or is null. */
export function auditDataset(options: AuditDatasetOptions = {}): fc.Arbitrary<AuditDataset> {
  const {minLength = 0, maxLength = 200, period = defaultAuditPeriod, idPrefix = 'audit-'} = options;
  const item = fc.record({
    fields: rowFields(period),
    projection: fc.constantFrom(...projectionStates),
    reconcile: fc.option(fc.nat(), {freq: 8, nil: null}),
  });
  return fc.array(item, {minLength, maxLength, size: 'max'}).map(items => {
    const rows: AuditRecordRow[] = [];
    const projection_states: Record<string, ProjectionState> = {};
    items.forEach(({fields: {offset: _offset, ...fields}, projection, reconcile}, index) => {
      const id = idPrefix + index;
      rows.push({
        ...fields, id, detection_request_id: 'det-' + id, link_evidence: fields.link_evidence ? {...fields.link_evidence} : null,
        reconciled_to: reconcile !== null && index > 0 ? rows[reconcile % index].id : null,
      });
      projection_states[id] = projection;
    });
    return {rows, projection_states};
  });
}

/** Tables to truncate between runs: inserting records fires triggers (0029) that fill these tables without a foreign key to the records. */
export const auditRecordTables = ['security_audit_records', 'moderation_metric_facts', 'moderation_metric_hourly'] as const;

const columns = [
  'id', 'detection_request_id', 'service_code', 'bailian_request_id', 'data_id', 'provider_account_id', 'request_time', 'risk_level',
  'labels', 'suggestion', 'content', 'scan_result', 'raw', 'account_id', 'tenant_id', 'card_id', 'conversation_id', 'link_evidence', 'reconciled_to',
] as const;
const jsonColumns = new Set<string>(['raw', 'link_evidence']);

/** Inserts rows with parameterized SQL. Rows are ordered so a reconciled_to target is always inserted first. */
export async function insertAuditRecords(db: Database, rows: readonly AuditRecordRow[]) {
  const chunkSize = 200;
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const values: unknown[] = [];
    const tuples = chunk.map(row => '(' + columns.map(column => {
      const value = row[column];
      values.push(jsonColumns.has(column) && value !== null ? JSON.stringify(value) : value);
      return '$' + values.length + (jsonColumns.has(column) ? '::jsonb' : '');
    }).join(',') + ')');
    await db.query(`INSERT INTO business_archive.security_audit_records(${columns.join(',')}) VALUES ${tuples.join(',')}`, values);
  }
}

// ---- Dashboard filters and permission scopes ----

const defined = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
const maybe = <T>(arbitrary: fc.Arbitrary<T>) => fc.option(arbitrary, {freq: 3, nil: undefined});
const matchValue = (key: MatchKey) => fc.constantFrom(...matchStrings[key], ...matchCoerced, 'absent-value');

/** Query parameters shared by every dashboard endpoint (admin.ts dashboardFilter). */
export const auditDashboardFilter: fc.Arbitrary<AuditDashboardFilter> = fc.record({
  tenant_id: maybe(fc.constantFrom(...auditTenants)),
  audit_source: maybe(fc.constantFrom(...auditSourceFilters)),
  model_id: maybe(matchValue('model_id')),
  model_version: maybe(matchValue('model_version')),
  policy_ref: maybe(matchValue('policy_ref')),
  policy_version: maybe(matchValue('policy_version')),
}).map(defined);

/** Detail-list query (admin.ts dashboardRecordFilter). risk_category is only valid with metric 'risk' (service.ts). */
export const auditDashboardRecordFilter: fc.Arbitrary<AuditDashboardRecordFilter> = fc.record({
  base: auditDashboardFilter,
  dimension: fc.constantFrom(...auditDimensionIds),
  scenario: fc.constantFrom(...auditScenarios),
  metric: fc.constantFrom(...auditMetrics),
  category: fc.constantFrom(...auditRiskCategoryIds),
  withCategory: fc.boolean(),
  page: fc.oneof({weight: 4, arbitrary: fc.integer({min: 1, max: 5})}, {weight: 1, arbitrary: fc.integer({min: 1, max: 100000})}, {weight: 1, arbitrary: fc.constant(100000)}),
  page_size: fc.oneof({weight: 4, arbitrary: fc.constantFrom(10, 20, 50, 100)}, {weight: 1, arbitrary: fc.integer({min: 1, max: 100})}),
}).map(({base, category, withCategory, ...rest}) => ({
  ...base, ...rest, ...(withCategory && rest.metric === 'risk' ? {risk_category: category} : {}),
}));

/** Permission scope: superadmin sees all tenants; a tenant-bound actor has tenant_id. include_risk_profile toggles R4 visibility. */
export const auditScope: fc.Arbitrary<AuditScope> = fc.oneof(
  fc.record({superadmin: fc.constant(true), include_risk_profile: fc.boolean()}),
  fc.record({superadmin: fc.constant(false), tenant_id: fc.constantFrom(...auditTenants), include_risk_profile: fc.boolean()}),
);

/** A scope together with a detail-list filter. */
export const auditDashboardQuery = fc.record({scope: auditScope, filter: auditDashboardRecordFilter});
