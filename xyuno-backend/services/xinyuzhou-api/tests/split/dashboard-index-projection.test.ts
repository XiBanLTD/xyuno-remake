import assert from 'node:assert/strict';
import test from 'node:test';
import {PROJECTOR_VERSION, projectAuditRecord, type DashboardIndexSource} from '../../src/data/security-audit/dashboard-index.js';
import {dashboardCategories, dashboardLabels, dashboardRisk, dashboardSource, dashboardStage, dashboardTechnicalState, dashboardWorkDetection} from '../../src/data/security-audit/dashboard-filter.js';
import {auditDimensions, auditRequestStage, auditResultEvidence, auditInputServices, auditOutputServices} from '../../src/shared/security-audit-results.js';
import {matchesDashboardRecord} from '../../src/data/security-audit/dashboard-accumulator.js';
import {DashboardEvidenceProjection, type DashboardProjectionRow} from '../../src/data/security-audit/dashboard-projection.js';
import type {AuditDashboardRecordFilter} from '../../src/business/ports/security-audit.js';

// Feature: capacity-remediation, Property 1 (hand-written examples; the generated property is task 7.3)
const record = (id: string, patch: Partial<DashboardIndexSource> = {}): DashboardIndexSource => ({
  id, detection_request_id: `req-${id}`, service_code: auditInputServices[0], bailian_request_id: null, data_id: null,
  provider_account_id: null, request_time: '2026-01-05 10:00:00.123456+00', risk_level: null, labels: null, suggestion: null,
  content: null, scan_result: null, raw: {}, account_id: null, tenant_id: null, card_id: null, conversation_id: null,
  link_evidence: null, dashboard_revision: '7', reconciled_to: null, ...patch,
});
const newFormat = JSON.stringify({Data: {Detail: [
  {Type: 'contentModeration', Level: 'high', Result: [{Label: 'violent_incidents', Level: 'high'}, {Label: 'nonLabel', Level: 'none'}]},
  {Type: 'promptAttack', Level: 'none', Result: []},
  {Type: 'sensitiveData', Level: 'unknown'},
]}});
const oldFormat = JSON.stringify({Data: {RiskLevel: 'medium', Result: [{Label: 'porn_a', Level: 'medium'}], AttackLevel: 'S2', AttackResult: [{Label: 'jailbreak', Level: 'S2'}], MaliciousUrlLevel: 'S0'}});
const cases: Record<string, DashboardIndexSource> = {
  realtimeInputNew: record('a', {raw: {source: 'realtime_guardrail', direction: 'input', status: 'detected', modality: 'text', model_id: 'm-1', model_version: 2, policy_ref: {k: 1}, policy_version: true}, risk_level: 'R2', scan_result: newFormat, labels: 'x,y', account_id: 'u1', tenant_id: 't1', card_id: 'c1', conversation_id: 'v1', content: 'hello'}),
  realtimeOutputOld: record('b', {raw: {source: 'realtime_guardrail', direction: 'output', status: 'detected', failure_reason: 'timeout'}, risk_level: 'R1', scan_result: oldFormat, account_id: 'u2', tenant_id: 't1'}),
  realtimeNoDirection: record('c', {raw: {source: 'realtime_guardrail', status: 'not_checked'}, risk_level: 'R0'}),
  realtimePolicyOff: record('d', {raw: {source: 'realtime_guardrail', status: 'detected', failure_reason: 'policy_off'}, risk_level: 'R3'}),
  cloudNew: record('e', {service_code: auditOutputServices[0], raw: {source: 'provider_history'}, risk_level: 'high', scan_result: newFormat, labels: 'Alpha, beta', tenant_id: 't2', account_id: 'u3'}),
  cloudOldNoSource: record('f', {raw: {}, risk_level: 'medium', scan_result: oldFormat, labels: '[{"label":"json-label","level":"medium"},"plain"]', content: ''}),
  cloudMalformedLabels: record('g', {raw: {}, risk_level: 'low', labels: '{"label": broken', scan_result: null}),
  invalidJson: record('h', {raw: {source: 'provider_history'}, risk_level: 'low', scan_result: '{not json'}),
  scalarScanResult: record('i', {raw: {}, risk_level: 'none', scan_result: '"text"'}),
  unknownService: record('j', {service_code: 'something_else', raw: {source: 'provider_history'}, risk_level: 'none'}),
  manualCard: record('k', {service_code: 'card_publication_review', raw: {}, risk_level: 'high', account_id: 'u4', tenant_id: 't1', content: 'card body', labels: 'a'}),
  workDetected: record('l', {service_code: 'card_security_check', raw: {source: 'frozen_work_moderation', status: 'detected', modality: 'image', model_id: 'wm'}, risk_level: 'R3', scan_result: newFormat, tenant_id: 't1', account_id: 'u5'}),
  workNotDetected: record('m', {raw: {source: 'frozen_work_moderation', status: 'queued', modality: 12}, risk_level: 'R0'}),
  r4: record('n', {raw: {source: 'realtime_guardrail', direction: 'input', status: 'detected'}, risk_level: 'R4', account_id: 'u6', tenant_id: 't1'}),
  reconciled: record('o', {raw: {source: 'provider_history'}, risk_level: 'high', reconciled_to: 'e'}),
  routing: record('p', {raw: {source: 'case_moderation_routing'}}),
  coverage: record('q', {raw: {source: 'frozen_work_coverage'}}),
  excludedBoolean: record('r', {raw: {excluded_test_data: true}}),
  excludedString: record('s', {raw: {excluded_test_data: 'true'}}),
  excludedFalse: record('t', {raw: {excluded_test_data: false}}),
  emptyLinks: record('u', {account_id: '', tenant_id: '', card_id: '', conversation_id: '', content: ''}),
  dataKeyLowerCamel: record('v', {raw: {data: {detail: [{type: 'sensitiveData', level: 'S3', result: [{label: 'id_number', level: 'S3'}]}]}}, risk_level: 'S3', labels: 'id_number'}),
};

for (const [name, row] of Object.entries(cases)) {
  test(`projectAuditRecord matches the legacy judgement functions: ${name}`, () => {
    const projected = projectAuditRecord(row);
    const evidence = auditResultEvidence(row);
    const labels = dashboardLabels(row, evidence.labels);
    const present = [...evidence.dimensions].filter(([, risk]) => risk !== undefined);
    const source = dashboardSource(row);
    assert.equal(projected.record_id, row.id);
    assert.equal(projected.revision, row.dashboard_revision);
    assert.equal(projected.projector_version, PROJECTOR_VERSION);
    assert.equal(projected.request_time, row.request_time);
    assert.equal(projected.tenant_id, row.tenant_id);
    assert.equal(projected.account_id, row.account_id);
    assert.equal(projected.risk_level, row.risk_level);
    assert.equal(projected.r4, row.risk_level === 'R4');
    assert.equal(projected.source, source);
    assert.equal(projected.manual, row.service_code === 'card_publication_review');
    assert.equal(projected.work, dashboardWorkDetection(row));
    assert.equal(projected.status_detected, row.raw.status === 'detected');
    assert.equal(projected.stage, source === 'card' ? null : dashboardStage(row) ?? auditRequestStage(row.service_code));
    assert.equal(projected.service_code, row.service_code);
    assert.equal(projected.risk, dashboardRisk(row));
    assert.equal(projected.technical, dashboardTechnicalState(row));
    assert.deepEqual(projected.dims_present, present.map(([id]) => id));
    assert.deepEqual(projected.dims_risk, present.filter(([, risk]) => risk === true).map(([id]) => id));
    assert.deepEqual(projected.labels, labels);
    assert.deepEqual(projected.categories, dashboardCategories(labels));
    assert.deepEqual(projected.dim_labels, Object.fromEntries([...evidence.dimension_labels].map(([id, set]) => [id, [...set]])));
    assert.deepEqual(projected.dim_categories, Object.fromEntries([...evidence.dimension_labels].map(([id, set]) => [id, dashboardCategories([...set])])));
    assert.equal(projected.invalid_scan_result, evidence.invalid_scan_result);
    assert.equal(projected.linked, !!row.account_id);
    assert.equal(projected.card_context, !!row.card_id);
    assert.equal(projected.conversation, !!row.conversation_id);
    assert.equal(projected.with_content, !!row.content);
    for (const key of ['model_id', 'model_version', 'policy_ref', 'policy_version'] as const) {
      assert.equal(projected[`match_${key}`], String(row.raw[key] ?? ''));
      const value = row.raw[key];
      assert.equal(projected[key], typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null);
    }
    assert.equal(projected.modality, typeof row.raw.modality === 'string' ? row.raw.modality : typeof row.raw.modality === 'number' ? String(row.raw.modality) : null);
  });
}

test('visibility follows the legacy WHERE conditions', () => {
  const visible = Object.fromEntries(Object.entries(cases).map(([name, row]) => [name, projectAuditRecord(row).visible]));
  for (const name of ['reconciled', 'routing', 'coverage', 'excludedBoolean', 'excludedString']) assert.equal(visible[name], false, name);
  for (const name of ['excludedFalse', 'realtimeInputNew', 'cloudNew', 'r4', 'manualCard', 'workDetected']) assert.equal(visible[name], true, name);
});

test('examples cover the interesting projections', () => {
  const {realtimeInputNew, workDetected, manualCard, invalidJson, r4, emptyLinks, cloudNew} = Object.fromEntries(
    Object.entries(cases).map(([name, row]) => [name, projectAuditRecord(row)]));
  assert.deepEqual([realtimeInputNew.source, realtimeInputNew.stage, realtimeInputNew.technical], ['realtime', 'input', 'confirmed']);
  assert.deepEqual(realtimeInputNew.dims_present, ['contentModeration', 'promptAttack']);
  assert.deepEqual(realtimeInputNew.dims_risk, ['contentModeration']);
  assert.equal(realtimeInputNew.match_policy_ref, '[object Object]');
  assert.equal(realtimeInputNew.match_policy_version, 'true');
  assert.equal(realtimeInputNew.policy_ref, null);
  assert.equal(realtimeInputNew.model_version, '2');
  assert.deepEqual([workDetected.source, workDetected.work, workDetected.stage, workDetected.status_detected], ['card', true, null, true]);
  assert.deepEqual([manualCard.source, manualCard.manual, manualCard.stage], ['card', true, null]);
  assert.equal(invalidJson.invalid_scan_result, true);
  assert.equal(r4.r4, true);
  assert.deepEqual([emptyLinks.linked, emptyLinks.card_context, emptyLinks.conversation, emptyLinks.with_content], [false, false, false, false]);
  assert.equal(cloudNew.source, 'cloud');
  assert.equal(cloudNew.stage, auditRequestStage(auditOutputServices[0]));
});

// The index columns alone must be enough to reproduce the row decision of matchesDashboardRecord (what the later SQL filter does).
test('index columns reproduce matchesDashboardRecord for every dimension, scenario, metric and category', () => {
  const dimensions = ['all', ...auditDimensions.map(item => item.id)] as const;
  const categories = [undefined, 'other', ...new Set(Object.values(cases).flatMap(row => projectAuditRecord(row).categories))];
  let compared = 0;
  for (const row of Object.values(cases)) {
    const index = projectAuditRecord(row);
    const projectionRow: DashboardProjectionRow = {...row, dashboard_projection: null};
    for (const dimension of dimensions) for (const scenario of ['all', 'input', 'output', 'card'] as const) for (const metric of ['total', 'risk'] as const)
      for (const risk_category of categories) for (const sourceFilter of [undefined, 'all', 'realtime', 'cloud', 'card'] as const)
        for (const model_id of [undefined, 'm-1', 'wm', '']) {
          const filter = {dimension, scenario, metric, risk_category, audit_source: sourceFilter, model_id, page: 1, page_size: 20} as AuditDashboardRecordFilter;
          const legacy = matchesDashboardRecord(projectionRow, filter, new DashboardEvidenceProjection());
          const fromIndex = (() => {
            if (filter.audit_source && filter.audit_source !== 'all' && index.source !== filter.audit_source) return false;
            if (filter.model_id && index.match_model_id !== filter.model_id) return false;
            const card = index.manual || index.work;
            const dimensionRisk = dimension === 'all' ? undefined : index.dims_present.includes(dimension) ? index.dims_risk.includes(dimension) : undefined;
            if (card) {
              if (scenario !== 'card' || dimension !== 'all' && (index.manual || index.modality !== dimension)) return false;
            } else {
              if (scenario === 'card' || scenario !== 'all' && index.stage !== scenario) return false;
              if (dimension !== 'all' && dimensionRisk === undefined) return false;
            }
            const risk = !index.manual && (dimension === 'all' || index.work ? index.risk : dimensionRisk === true);
            if (metric === 'risk' && !risk) return false;
            if (risk_category && !(dimension === 'all' ? index.categories : index.dim_categories[dimension] ?? []).includes(risk_category)) return false;
            return true;
          })();
          assert.equal(fromIndex, legacy, JSON.stringify({id: row.id, dimension, scenario, metric, risk_category, sourceFilter, model_id}));
          compared++;
        }
  }
  assert.ok(compared > 1000);
});
