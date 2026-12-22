import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {PROJECTOR_VERSION, projectAuditRecord, type DashboardIndexRow, type DashboardIndexSource} from '../../src/data/security-audit/dashboard-index.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {dashboardCategories, dashboardLabels, dashboardRisk, dashboardSource, dashboardStage, dashboardTechnicalState, dashboardWorkDetection} from '../../src/data/security-audit/dashboard-filter.js';
import {matchesDashboardRecord} from '../../src/data/security-audit/dashboard-accumulator.js';
import {DashboardEvidenceProjection} from '../../src/data/security-audit/dashboard-projection.js';
import {auditRequestStage, auditResultEvidence} from '../../src/shared/security-audit-results.js';
import type {AuditDashboardRecordFilter} from '../../src/business/ports/security-audit.js';
import {auditDashboardRecordFilter, auditDataset, auditRecordTables, insertAuditRecords, type AuditRecordRow} from './generators/audit-records.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';

/**
 * The legacy computation of every index column, written from the old judgement functions and the legacy WHERE conditions,
 * without calling projectAuditRecord.
 */
function legacyColumns(row: DashboardIndexSource): DashboardIndexRow {
  const evidence = auditResultEvidence(row);
  const labels = dashboardLabels(row, evidence.labels);
  const present = [...evidence.dimensions].filter(([, risk]) => risk !== undefined);
  const source = dashboardSource(row);
  const shown = (key: string) => {
    const value = row.raw[key];
    return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null;
  };
  return {
    record_id: row.id,
    revision: row.dashboard_revision,
    projector_version: PROJECTOR_VERSION,
    request_time: row.request_time,
    tenant_id: row.tenant_id,
    account_id: row.account_id,
    visible: row.reconciled_to === null && !['case_moderation_routing', 'frozen_work_coverage'].includes(String(row.raw.source ?? ''))
      && String(row.raw.excluded_test_data ?? 'false') !== 'true',
    r4: row.risk_level === 'R4',
    risk_level: row.risk_level,
    source,
    manual: row.service_code === 'card_publication_review',
    work: dashboardWorkDetection(row),
    status_detected: row.raw.status === 'detected',
    stage: source === 'card' ? null : dashboardStage(row) ?? auditRequestStage(row.service_code),
    modality: shown('modality'),
    model_id: shown('model_id'),
    model_version: shown('model_version'),
    policy_ref: shown('policy_ref'),
    policy_version: shown('policy_version'),
    match_model_id: String(row.raw.model_id ?? ''),
    match_model_version: String(row.raw.model_version ?? ''),
    match_policy_ref: String(row.raw.policy_ref ?? ''),
    match_policy_version: String(row.raw.policy_version ?? ''),
    service_code: row.service_code,
    risk: dashboardRisk(row),
    technical: dashboardTechnicalState(row),
    dims_present: present.map(([id]) => id),
    dims_risk: present.filter(([, risk]) => risk === true).map(([id]) => id),
    labels,
    categories: dashboardCategories(labels),
    dim_labels: Object.fromEntries([...evidence.dimension_labels].map(([id, set]) => [id, [...set]])),
    dim_categories: Object.fromEntries([...evidence.dimension_labels].map(([id, set]) => [id, dashboardCategories([...set])])),
    invalid_scan_result: evidence.invalid_scan_result,
    linked: !!row.account_id,
    card_context: !!row.card_id,
    conversation: !!row.conversation_id,
    with_content: !!row.content,
  };
}

/** The row as the legacy read SQL returns it: request_time::text in UTC, dashboard_revision::text, raw and link_evidence as parsed jsonb. */
function toSource(row: AuditRecordRow, index: number): DashboardIndexSource {
  return {
    ...row,
    request_time: new Date(row.request_time).toISOString().replace('T', ' ').replace(/(\.\d+)?Z$/, '+00'),
    dashboard_revision: String(1 + index),
  } as DashboardIndexSource;
}

// The select list PgDashboardIndexStore.projectBatch uses to read records (not exported there).
const sourceColumns = `id,detection_request_id,service_code,bailian_request_id,data_id,provider_account_id,request_time::text,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id,card_id,conversation_id,link_evidence,dashboard_revision::text,reconciled_to`;
const indexColumns = [
  'record_id', 'projector_version', 'tenant_id', 'account_id', 'visible', 'r4', 'risk_level', 'source', 'manual', 'work', 'status_detected', 'stage', 'modality',
  'model_id', 'model_version', 'policy_ref', 'policy_version', 'match_model_id', 'match_model_version', 'match_policy_ref', 'match_policy_version',
  'service_code', 'risk', 'technical', 'dims_present', 'dims_risk', 'labels', 'categories', 'dim_labels', 'dim_categories',
  'invalid_scan_result', 'linked', 'card_context', 'conversation', 'with_content',
] as const satisfies readonly (keyof DashboardIndexRow)[];
const indexSelect = `${indexColumns.join(',')},revision::text AS revision,request_time::text AS request_time`;

// Feature: capacity-remediation, Property 1: 投影与旧判断函数一致
test('projectAuditRecord equals the legacy judgement functions for every column', () => {
  const seen = {runs: 0, rows: 0, visible: 0, hidden: 0, card: 0, realtime: 0, cloud: 0, r4: 0, dims: 0, labels: 0, categories: 0, invalid: 0, confirmed: 0, failed: 0, coerced: 0};
  fc.assert(fc.property(auditDataset(), dataset => {
    dataset.rows.forEach((generated, index) => {
      const row = toSource(generated, index);
      const projected = projectAuditRecord(row);
      const expected = legacyColumns(row);
      assert.deepStrictEqual(projected, expected, row.id);
      // Same key order of the structured columns, as the legacy evidence maps produce it.
      assert.equal(JSON.stringify(projected), JSON.stringify(expected), row.id);
      seen.rows++;
      if (projected.visible) seen.visible++; else seen.hidden++;
      seen[projected.source]++;
      if (projected.r4) seen.r4++;
      if (projected.dims_present.length) seen.dims++;
      if (projected.labels.length) seen.labels++;
      if (projected.categories.length) seen.categories++;
      if (projected.invalid_scan_result) seen.invalid++;
      if (projected.technical === 'confirmed') seen.confirmed++;
      if (projected.technical === 'failed') seen.failed++;
      if (['true', 'false', '[object Object]'].includes(projected.match_model_id) && projected.model_id === null) seen.coerced++;
    });
    seen.runs++;
  }), propertyRuns);
  assert.equal(seen.runs, propertyRuns.numRuns);
  // Guards against a vacuous pass.
  for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `no ${name} in the generated data: ${JSON.stringify(seen)}`);
});

// Feature: capacity-remediation, Property 1: 投影与旧判断函数一致
test('the index rows PgDashboardIndexStore writes equal the legacy computation after a jsonb round trip', async () => {
  await withCaseDatabase(async db => {
    const store = new PgDashboardIndexStore(db);
    const seen = {runs: 0, rows: 0, visible: 0, hidden: 0};
    await fc.assert(fc.asyncProperty(auditDataset(), async dataset => {
      await truncate(db, [...auditRecordTables, 'security_audit_dashboard_queue']);
      await insertAuditRecords(db, dataset.rows);
      // The insert trigger queued every record; drain the queue through the real write path.
      let claimed: number;
      do claimed = (await store.projectBatch(1000)).claimed; while (claimed > 0);

      const stored = (await db.query<DashboardIndexSource>(`SELECT ${sourceColumns} FROM business_archive.security_audit_records ORDER BY id`)).rows;
      const index = (await db.query<DashboardIndexRow>(`SELECT ${indexSelect} FROM business_archive.security_audit_dashboard_index ORDER BY record_id`)).rows;
      assert.equal(stored.length, dataset.rows.length);
      // The select list must cover every index column, so a column added later cannot escape the comparison.
      if (index.length) assert.deepEqual(Object.keys(index[0]).sort(), Object.keys(legacyColumns(stored[0])).sort());
      assert.deepStrictEqual(index.map(row => row.record_id), stored.map(row => row.id));
      stored.forEach((row, position) => assert.deepStrictEqual(index[position], legacyColumns(row), row.id));

      // The database round trip must not change the projection of the generated row (key order, number precision).
      const generated = new Map(dataset.rows.map((row, position) => [row.id, projectAuditRecord(toSource(row, position))]));
      for (const row of stored) {
        const {request_time: _time, revision: _revision, ...fromDb} = projectAuditRecord(row);
        const {request_time: _t, revision: _r, ...fromGenerated} = generated.get(row.id)!;
        assert.deepStrictEqual(fromDb, fromGenerated, row.id);
      }

      // visible against the legacy WHERE condition of the dashboard SQL.
      const legacyVisible = (await db.query<{id: string}>(`
        SELECT id FROM business_archive.security_audit_records
        WHERE reconciled_to IS NULL AND coalesce(raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
          AND COALESCE(raw->>'excluded_test_data','false') <> 'true' ORDER BY id`)).rows.map(row => row.id);
      assert.deepStrictEqual(index.filter(row => row.visible).map(row => row.record_id), legacyVisible);
      // r4 against the legacy R4 condition.
      const legacyR4 = (await db.query<{id: string}>(`SELECT id FROM business_archive.security_audit_records WHERE risk_level IS NOT DISTINCT FROM 'R4' ORDER BY id`)).rows.map(row => row.id);
      assert.deepStrictEqual(index.filter(row => row.r4).map(row => row.record_id), legacyR4);

      seen.runs++;
      seen.rows += index.length;
      seen.visible += legacyVisible.length;
      seen.hidden += index.length - legacyVisible.length;
    }), propertyRuns);
    assert.equal(seen.runs, propertyRuns.numRuns);
    assert.ok(seen.rows > 0 && seen.visible > 0 && seen.hidden > 0, 'coverage too low: ' + JSON.stringify(seen));
  });
});

// Feature: capacity-remediation, Property 1: 投影与旧判断函数一致
test('index columns alone reproduce matchesDashboardRecord for generated filters', () => {
  const seen = {runs: 0, compared: 0, matched: 0, rejected: 0, cards: 0, categories: 0};
  // Random base fields (tenant, source, model, policy) almost never match, so each filter is also tried without them and with
  // values taken from one of the dataset rows.
  const variants = fc.array(fc.record({
    filter: auditDashboardRecordFilter, base: fc.constantFrom('random', 'bare', 'derived'), pick: fc.nat(), use: fc.array(fc.boolean(), {minLength: 6, maxLength: 6}),
  }), {minLength: 5, maxLength: 12});
  fc.assert(fc.property(auditDataset({minLength: 1}), variants, (dataset, variants) => {
    const projected = dataset.rows.map((generated, position) => projectAuditRecord(toSource(generated, position)));
    const filters = variants.map(({filter, base, pick, use}) => {
      if (base === 'random') return filter;
      const {tenant_id: _t, audit_source: _s, model_id: _m, model_version: _v, policy_ref: _r, policy_version: _p, ...rest} = filter;
      if (base === 'bare') return rest as AuditDashboardRecordFilter;
      const from = projected[pick % projected.length];
      return {
        ...rest,
        ...(use[0] && from.tenant_id ? {tenant_id: from.tenant_id} : {}),
        ...(use[1] ? {audit_source: from.source} : {}),
        ...(use[2] && from.match_model_id ? {model_id: from.match_model_id} : {}),
        ...(use[3] && from.match_model_version ? {model_version: from.match_model_version} : {}),
        ...(use[4] && from.match_policy_ref ? {policy_ref: from.match_policy_ref} : {}),
        ...(use[5] && from.match_policy_version ? {policy_version: from.match_policy_version} : {}),
      } as AuditDashboardRecordFilter;
    });
    dataset.rows.forEach((generated, position) => {
      const row = toSource(generated, position);
      const index = projected[position];
      for (const filter of filters) {
        const legacy = matchesDashboardRecord({...row, dashboard_projection: null}, filter, new DashboardEvidenceProjection());
        const fromIndex = matchesFromIndex(index, filter);
        assert.equal(fromIndex, legacy, JSON.stringify({id: row.id, filter}));
        seen.compared++;
        if (legacy) {
          seen.matched++;
          if (index.manual || index.work) seen.cards++;
          if (filter.risk_category) seen.categories++;
        } else seen.rejected++;
      }
    });
    seen.runs++;
  }), propertyRuns);
  assert.equal(seen.runs, propertyRuns.numRuns);
  for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `no ${name}: ${JSON.stringify(seen)}`);
});

/** What the later SQL filter can decide from the index columns only (the filter's tenant, source, model and policy fields included). */
function matchesFromIndex(index: DashboardIndexRow, filter: AuditDashboardRecordFilter) {
  if (filter.tenant_id && index.tenant_id !== filter.tenant_id) return false;
  if (filter.audit_source && filter.audit_source !== 'all' && index.source !== filter.audit_source) return false;
  if (filter.model_id && index.match_model_id !== filter.model_id) return false;
  if (filter.model_version && index.match_model_version !== filter.model_version) return false;
  if (filter.policy_ref && index.match_policy_ref !== filter.policy_ref) return false;
  if (filter.policy_version && index.match_policy_version !== filter.policy_version) return false;
  const card = index.manual || index.work;
  const dimension = filter.dimension;
  const dimensionRisk = dimension === 'all' ? undefined : index.dims_present.includes(dimension) ? index.dims_risk.includes(dimension) : undefined;
  if (card) {
    if (filter.scenario !== 'card' || dimension !== 'all' && (index.manual || index.modality !== dimension)) return false;
  } else {
    if (filter.scenario === 'card' || filter.scenario !== 'all' && index.stage !== filter.scenario) return false;
    if (dimension !== 'all' && dimensionRisk === undefined) return false;
  }
  const risk = !index.manual && (dimension === 'all' || index.work ? index.risk : dimensionRisk === true);
  if (filter.metric === 'risk' && !risk) return false;
  if (filter.risk_category && !(dimension === 'all' ? index.categories : index.dim_categories[dimension] ?? []).includes(filter.risk_category)) return false;
  return true;
}
