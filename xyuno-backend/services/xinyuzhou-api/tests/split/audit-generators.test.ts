import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {auditResultEvidence} from '../../src/shared/security-audit-results.js';
import {
  auditDashboardFilter, auditDashboardQuery, auditRecordTables, auditDataset, auditDimensionIds, auditMatchKeys, auditMetrics, auditRiskLevels,
  auditScenarios, auditScope, auditServiceCodes, auditSourceFilters, auditSources, defaultAuditPeriod, insertAuditRecords,
  projectionStates, type AuditRecordRow,
} from './generators/audit-records.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';

const seed = 20261214;
const sample = <T>(arbitrary: fc.Arbitrary<T>, numRuns = 200) => fc.sample(arbitrary, {numRuns, seed});

test('generated datasets insert into the case database and keep ids, references and period consistent', async () => {
  const start = Date.parse(defaultAuditPeriod.start_at);
  const end = start + defaultAuditPeriod.days * 86400000;
  await withCaseDatabase(async db => {
    let inserted = 0;
    await fc.assert(fc.asyncProperty(auditDataset({maxLength: 200}), async dataset => {
      await truncate(db, auditRecordTables);
      await insertAuditRecords(db, dataset.rows);
      const {rows: [stored]} = await db.query<{count: number; linked: number; distinct_raw: number}>(
        `SELECT count(*)::int count, count(reconciled_to)::int linked, count(DISTINCT raw)::int distinct_raw
         FROM business_archive.security_audit_records`);
      assert.equal(stored.count, dataset.rows.length);
      assert.equal(stored.linked, dataset.rows.filter(row => row.reconciled_to !== null).length);
      assert.equal(new Set(dataset.rows.map(row => row.id)).size, dataset.rows.length);
      assert.deepEqual(Object.keys(dataset.projection_states).sort(), dataset.rows.map(row => row.id).sort());
      for (const row of dataset.rows) {
        const time = Date.parse(row.request_time);
        assert.ok(time >= start && time < end, row.id + ' request_time outside the period');
      }
      inserted += dataset.rows.length;
    }), propertyRuns);
    assert.ok(inserted > 0);
  });
});

test('datasets respect the maxLength parameter', async () => {
  for (const dataset of await sample(auditDataset({maxLength: 7}), 50)) assert.ok(dataset.rows.length <= 7);
  assert.ok((await sample(auditDataset({minLength: 3, maxLength: 3}), 20)).every(dataset => dataset.rows.length === 3));
});

const scanKind = (row: AuditRecordRow) => {
  if (row.scan_result === null) return 'null';
  let parsed: unknown;
  try { parsed = JSON.parse(row.scan_result); } catch { return 'invalid_json'; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'non_object';
  const keys = new Set<string>();
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) { keys.add(key.toLowerCase()); walk(item); }
  };
  walk(parsed);
  if ('data' in parsed || 'Data' in parsed) return 'data_wrapped';
  if (keys.has('detail')) return 'detail';
  if (keys.has('attacklevel')) return 'attack_fields';
  return 'legacy_result';
};
const labelsKind = (row: AuditRecordRow) => {
  const value = row.labels;
  if (value === null) return 'null';
  if (value.startsWith('[') || value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) && parsed.some(item => item && typeof item === 'object') ? 'json_objects' : Array.isArray(parsed) ? 'json_strings' : 'json_single';
    } catch { return 'invalid_json'; }
  }
  return 'delimited';
};
const typeOf = (value: unknown) => value === undefined ? 'missing' : value === null ? 'null' : typeof value;

test('sampled datasets cover every source, service code, risk level, scan_result, labels and raw key type', async () => {
  const rows = (await sample(auditDataset({maxLength: 60}), 100)).flatMap(dataset => dataset.rows);
  assert.ok(rows.length > 2000);

  const sources = new Set(rows.map(row => row.raw.source));
  assert.deepEqual([...sources].sort(), [...auditSources].sort());

  const codes = new Set(rows.map(row => row.service_code));
  for (const group of Object.values(auditServiceCodes)) for (const code of group) assert.ok(codes.has(code), 'service_code ' + code);

  assert.deepEqual(new Set(rows.map(row => row.risk_level)), new Set(auditRiskLevels));

  assert.deepEqual(new Set(rows.map(scanKind)), new Set(['null', 'invalid_json', 'non_object', 'data_wrapped', 'detail', 'attack_fields', 'legacy_result']));
  assert.deepEqual(new Set(rows.map(labelsKind)), new Set(['null', 'delimited', 'json_strings', 'json_objects', 'json_single', 'invalid_json']));

  for (const key of auditMatchKeys) {
    assert.deepEqual(new Set(rows.map(row => typeOf(row.raw[key]))), new Set(['string', 'number', 'boolean', 'object', 'missing']), key);
  }

  for (const key of ['tenant_id', 'account_id', 'card_id', 'conversation_id', 'content', 'link_evidence', 'reconciled_to'] as const) {
    assert.ok(rows.some(row => row[key] === null), key + ' null');
    assert.ok(rows.some(row => row[key] !== null), key + ' set');
  }
  assert.deepEqual(new Set(rows.map(row => row.tenant_id)).size, 4);
  assert.ok(rows.some(row => row.raw.excluded_test_data === true));
  assert.ok(rows.some(row => row.raw.excluded_test_data === 'true'));
  assert.ok(rows.some(row => row.raw.excluded_test_data === undefined));
  assert.ok(rows.some(row => row.content === ''));
});

test('generated scan_result covers real parser outcomes: dimensions detected, invalid results, and labels', async () => {
  const rows = (await sample(auditDataset({maxLength: 60}), 50)).flatMap(dataset => dataset.rows);
  const evidence = rows.map(row => auditResultEvidence(row));
  assert.ok(evidence.some(item => item.dimensions.size > 0));
  assert.ok(evidence.some(item => [...item.dimensions.values()].includes(true)));
  assert.ok(evidence.some(item => [...item.dimensions.values()].includes(false)));
  assert.ok(evidence.some(item => item.invalid_scan_result));
  assert.ok(evidence.some(item => item.labels.length > 0));
  assert.ok(evidence.some(item => item.dimension_labels.size > 0));
});

test('projection state marks cover all four states and are keyed by row id', async () => {
  const datasets = await sample(auditDataset({maxLength: 40}), 50);
  const marks = datasets.flatMap(dataset => Object.values(dataset.projection_states));
  assert.deepEqual(new Set(marks), new Set(projectionStates));
});

test('dashboard filters cover dimension, scenario, metric, risk_category, audit_source, match fields, tenant, paging and scope', async () => {
  const queries = await sample(auditDashboardQuery, 400);
  const filters = queries.map(query => query.filter);
  assert.deepEqual(new Set(filters.map(filter => filter.dimension)), new Set(auditDimensionIds));
  assert.deepEqual(new Set(filters.map(filter => filter.scenario)), new Set(auditScenarios));
  assert.deepEqual(new Set(filters.map(filter => filter.metric)), new Set(auditMetrics));
  assert.deepEqual(new Set(filters.map(filter => filter.audit_source)), new Set([...auditSourceFilters, undefined]));
  assert.ok(filters.some(filter => filter.risk_category !== undefined) && filters.some(filter => filter.risk_category === undefined));
  for (const filter of filters) {
    if (filter.risk_category !== undefined) assert.equal(filter.metric, 'risk');
    assert.ok(Number.isSafeInteger(filter.page) && filter.page >= 1 && filter.page <= 100000);
    assert.ok(Number.isSafeInteger(filter.page_size) && filter.page_size >= 1 && filter.page_size <= 100);
  }
  for (const key of auditMatchKeys) {
    assert.ok(filters.some(filter => filter[key] !== undefined), key + ' set');
    assert.ok(filters.some(filter => filter[key] === undefined), key + ' unset');
  }
  assert.ok(filters.some(filter => filter.tenant_id !== undefined) && filters.some(filter => filter.tenant_id === undefined));
  assert.ok(filters.some(filter => filter.page === 1) && filters.some(filter => filter.page === 100000));
  assert.ok(filters.some(filter => filter.page_size === 100));

  const scopes = queries.map(query => query.scope);
  assert.ok(scopes.some(scope => scope.superadmin && scope.tenant_id === undefined));
  assert.ok(scopes.some(scope => !scope.superadmin && typeof scope.tenant_id === 'string'));
  assert.ok(scopes.some(scope => scope.include_risk_profile === true) && scopes.some(scope => scope.include_risk_profile === false));
});

test('shared dashboard filter generator omits unset keys', async () => {
  for (const filter of await sample(auditDashboardFilter, 100)) for (const value of Object.values(filter)) assert.notEqual(value, undefined);
  for (const scope of await sample(auditScope, 50)) assert.equal(scope.superadmin, scope.tenant_id === undefined);
});
