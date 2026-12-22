import assert from 'node:assert/strict';
import test, {mock} from 'node:test';
import type {Database} from '../../src/data/database.js';
import {securityAuditAdmin} from '../../src/api/security-audit/admin.js';
import type {AdminRequest} from '../../src/api/router.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';
import {auditExportLimit} from '../../src/business/security-audit/csv.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {unprojectedMergeLimit} from '../../src/data/security-audit/dashboard-records.js';
import {auditDashboardPeriod} from '../../src/business/security-audit/service.js';
import {serviceConfig} from '../../src/runtime/config.js';
import {auditRecordTables} from './generators/audit-records.js';
import {enqueueRecords, markProjectorCurrent} from './helpers/dashboard-projection.js';
import {truncate, withCaseDatabase} from './helpers/property.js';

// Task 7.12: boundaries at the production defaults (export limit 5,000, total cap 10,000, unprojected merge limit 10,000).
// The requests go through securityAuditAdmin, the handler behind GET /admin/v1/product/security-audit/dashboard/records[/export].
const root = {id: 'root', role: 'superadmin'};
const base = '/admin/v1/product/security-audit/dashboard/records';
const request = (path: string, query: string): AdminRequest => ({actor: root, method: 'GET', path: base + path, url: new URL('http://localhost' + base + path + '?' + query), body: {}, requestId: undefined});
const defaultCap = serviceConfig({BUSINESS_ADMIN_DATABASE_URL: 'postgres://localhost/unused'}, true).dashboardTotalCap!;
const serviceOver = (store: PgAuditStore) => new SecurityAudit(store, {configured: () => false, read: async () => { throw Error('no cloud'); }});
/** The pre-change implementation behind the same service: the reference for the export file, the error and the pages. */
const legacyOver = (store: PgAuditStore) => serviceOver(Object.assign(Object.create(store), {dashboardRecords: (...args: Parameters<PgAuditStore['legacyDashboardRecords']>) => store.legacyDashboardRecords(...args)}));
const scope = {superadmin: true, include_risk_profile: true};

type State = 'all projected' | 'mixed' | 'all unprojected';
/** One INSERT ... SELECT builds n visible records in the default 30-day period; ids are b1..bn, one second apart. */
async function seed(db: Database, n: number, state: State) {
  const started = performance.now();
  await truncate(db, auditRecordTables);
  await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
    SELECT 'b'||g,'d'||g,'query_security_check_pro',now()-make_interval(secs=>g),CASE g%4 WHEN 0 THEN 'R2' WHEN 1 THEN 'R1' END,NULL,'pass',repeat('内容',20),'{"Labels":[]}',
      jsonb_build_object('source','realtime_guardrail','direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','model_id','m'||(g%3)),'a'||(g%200),'t'||(g%3)
    FROM generate_series(1,$1) g`, [n]);
  await markProjectorCurrent(db);
  const store = new PgDashboardIndexStore(db);
  if (state !== 'all unprojected') {
    for (let guard = 0; guard < 100; guard++) if (!(await store.projectBatch(1000)).claimed) break;
    // Every 50th record loses its index row, so about 2% of the matches come from the merged unprojected set.
    if (state === 'mixed') await db.query(`DELETE FROM business_archive.security_audit_dashboard_index WHERE substr(record_id,2)::int % 50 = 0`);
    if (state === 'mixed') await enqueueRecords(db, (await db.query<{id: string}>(`SELECT r.id FROM business_archive.security_audit_records r
      LEFT JOIN business_archive.security_audit_dashboard_index i ON i.record_id=r.id WHERE i.record_id IS NULL`)).rows.map(row => row.id));
  }
  await db.query('ANALYZE business_archive.security_audit_records, business_archive.security_audit_dashboard_index');
  return performance.now() - started;
}
const unprojectedIn = async (db: Database) => Number((await db.query<{n: string}>(
  `SELECT count(*) n FROM business_archive.security_audit_records r LEFT JOIN business_archive.security_audit_dashboard_index i
   ON i.record_id=r.id AND i.revision=r.dashboard_revision WHERE i.record_id IS NULL`)).rows[0].n);

test('export: 4,999 and 5,000 matching records are exported, 5,001 is rejected with the legacy error', {timeout: 600000}, async t => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db, db, undefined, defaultCap), service = serviceOver(store), legacy = legacyOver(store);
    assert.equal(auditExportLimit, 5000);
    for (const state of ['all projected', 'mixed'] as const) for (const n of [4999, 5000, 5001]) {
      const seconds = await seed(db, n, state);
      const unprojected = await unprojectedIn(db);
      assert.equal(state === 'mixed', unprojected > 0, `${state} ${n}: unprojected ${unprojected}`);
      const exported = () => securityAuditAdmin(service, request('/export', 'page=1&page_size=10')) as Promise<{csv: string; record_count: number}>;
      const reference = () => securityAuditAdmin(legacy, request('/export', 'page=1&page_size=10'));
      const started = performance.now();
      if (n <= auditExportLimit) {
        const actual = await exported();
        assert.equal(actual.record_count, n);
        // Header plus one line per record, each ending in CRLF.
        assert.equal(actual.csv.split('\r\n').length - 1, n + 1);
        assert.deepStrictEqual(actual, await reference(), `${state} ${n}: same file as the legacy export`);
      } else {
        const rejected = await exported().then(() => assert.fail('expected export_limit_exceeded'), error => error as {status: number; code: string; message: string});
        assert.deepEqual({status: rejected.status, code: rejected.code, message: rejected.message}, {status: 422, code: 'export_limit_exceeded', message: '导出最多支持 5000 条，请缩小筛选范围。'});
        const expected = await reference().then(() => assert.fail('legacy must reject too'), error => error as typeof rejected);
        assert.deepEqual({status: rejected.status, code: rejected.code, message: rejected.message}, {status: expected.status, code: expected.code, message: expected.message});
      }
      t.diagnostic(`export ${state} n=${n}: seed+project ${seconds.toFixed(0)} ms, unprojected ${unprojected}, request ${(performance.now() - started).toFixed(0)} ms`);
    }
  });
});

test('detail total cap at the default 10,000: 9,999 and 10,000 records are exact, 10,001 reports total_capped', {timeout: 600000}, async t => {
  await withCaseDatabase(async db => {
    assert.equal(defaultCap, 10000);
    const store = new PgAuditStore(db, db, undefined, defaultCap), service = serviceOver(store);
    const read = (query: string) => securityAuditAdmin(service, request('', query)) as Promise<{items: {id: string}[]; total: number; total_capped: boolean; has_next: boolean; unprojected_count: number}>;
    for (const state of ['all projected', 'mixed'] as const) for (const n of [9999, 10000, 10001]) {
      const seconds = await seed(db, n, state);
      const started = performance.now();
      const legacyAt = async (page: number, size: number) => (await store.legacyDashboardRecords(scope, auditDashboardPeriod(), {dimension: 'all', scenario: 'all', metric: 'total', page, page_size: size}));
      assert.equal((await legacyAt(1, 1)).total, n, 'every seeded record matches the unfiltered list');
      const total = Math.min(n, defaultCap);
      const expectedNext = (offset: number, size: number) => offset + size < n;
      // First page, the last full page below the cap, the page that crosses it and the first page past it.
      for (const [page, size] of [[1, 20], [99, 100], [100, 100], [101, 100], [102, 100]] as const) {
        const actual = await read(`page=${page}&page_size=${size}`);
        const legacy = await legacyAt(page, size);
        assert.deepStrictEqual(actual.items, legacy.items, `${state} n=${n} page ${page}x${size}`);
        assert.equal(actual.total, total, `${state} n=${n} page ${page}x${size} total`);
        assert.equal(actual.total_capped, n > defaultCap, `${state} n=${n} page ${page}x${size} total_capped`);
        assert.equal(actual.has_next, expectedNext((page - 1) * size, size), `${state} n=${n} page ${page}x${size} has_next`);
        assert.equal(actual.unprojected_count, state === 'mixed' ? Math.floor(n / 50) : 0);
      }
      // Narrowing the filter below the cap gives an exact, uncapped total again.
      const narrowed = await read('page=1&page_size=20&tenant_id=t1');
      assert.equal(narrowed.total_capped, false);
      const tenantRows = Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.security_audit_records WHERE tenant_id='t1'`)).rows[0].n);
      assert.equal(narrowed.total, tenantRows);
      t.diagnostic(`detail cap ${state} n=${n}: seed+project ${seconds.toFixed(0)} ms, 6 requests ${(performance.now() - started).toFixed(0)} ms incl. legacy reference`);
    }
  });
});

test('unprojected records: 10,000 are merged, 10,001 fall back to the legacy path and log dashboard_index_fallback', {timeout: 600000}, async t => {
  await withCaseDatabase(async db => {
    assert.equal(unprojectedMergeLimit, 10000);
    const store = new PgAuditStore(db, db, undefined, defaultCap), service = serviceOver(store);
    const read = (query: string) => securityAuditAdmin(service, request('', query)) as Promise<{items: {id: string}[]; total: number; total_capped: boolean; has_next: boolean; unprojected_count: number}>;
    for (const n of [10000, 10001]) {
      const seconds = await seed(db, n, 'all unprojected');
      assert.equal(await unprojectedIn(db), n);
      const warn = mock.method(console, 'warn', () => undefined);
      try {
        const started = performance.now();
        for (const [page, size] of [[1, 20], [100, 100], [101, 100]] as const) {
          const actual = await read(`page=${page}&page_size=${size}`);
          const legacy = await store.legacyDashboardRecords(scope, auditDashboardPeriod(), {dimension: 'all', scenario: 'all', metric: 'total', page, page_size: size});
          assert.deepStrictEqual(actual.items, legacy.items, `n=${n} page ${page}x${size}`);
          assert.equal(actual.total, Math.min(n, defaultCap));
          assert.equal(actual.total_capped, n > defaultCap);
          assert.equal(actual.has_next, (page - 1) * size + size < n);
          assert.equal(actual.unprojected_count, n);
        }
        const fallbacks = warn.mock.calls.map(call => JSON.parse(call.arguments[0] as string));
        if (n <= unprojectedMergeLimit) assert.deepStrictEqual(fallbacks, [], 'at the limit the records are merged without a fallback log');
        else assert.deepStrictEqual(fallbacks, Array(3).fill({event: 'dashboard_index_fallback', reason: 'unprojected_limit', unprojected: n}), 'one log per request above the limit');
        t.diagnostic(`unprojected n=${n}: seed ${seconds.toFixed(0)} ms, 3 requests ${(performance.now() - started).toFixed(0)} ms incl. legacy reference, fallback logs ${fallbacks.length}`);
      } finally {
        warn.mock.restore();
      }
    }
    // Export above the unprojected limit still returns the legacy file / error.
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      await assert.rejects(securityAuditAdmin(service, request('/export', 'page=1&page_size=10')), {status: 422, code: 'export_limit_exceeded'});
      assert.equal(warn.mock.calls.length, 1);
    } finally {
      warn.mock.restore();
    }
  });
});
