import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {PgRetentionStore} from '../../src/data/security-audit/retention-store.js';
import {insertAuditRecords, type AuditRecordRow} from './generators/audit-records.js';
import {dashboardTables, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
// Task 21.6 (requirements 17.5, 17.6): the change log of the hourly pre-aggregation is appended by statement-level triggers on the index
// table, in the transaction that writes, updates or deletes index rows, including the cascade of a retention delete.
const tables = [...dashboardTables, 'security_audit_dashboard_rollup_hours', 'security_audit_dashboard_rollup_dirty'] as const;
const record = (id: string, time: string, extra: Partial<AuditRecordRow> = {}): AuditRecordRow => ({
  id, detection_request_id: 'det-' + id, service_code: 'query_security_check_pro', bailian_request_id: null, data_id: null, provider_account_id: null,
  request_time: time, risk_level: 'R1', labels: null, suggestion: null, content: 'x', scan_result: null,
  raw: {source: 'realtime_guardrail', direction: 'input', status: 'detected', modality: 'text'},
  account_id: 'acct-1', tenant_id: 'tenant-a', card_id: null, conversation_id: null, link_evidence: null, reconciled_to: null, ...extra,
});
const hourText = (time: string) => new Date(Math.floor(Date.parse(time) / 3600000) * 3600000).toISOString().replace('.000Z', 'Z');
const hours = (times: string[]) => [...new Set(times.map(hourText))].sort();
const dirty = async (db: Database) => (await db.query<{h: string}>(
  `SELECT to_char(hour AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS h FROM business_archive.security_audit_dashboard_rollup_dirty ORDER BY hour, id`)).rows.map(row => row.h);
const clearLog = (db: Database) => db.query('DELETE FROM business_archive.security_audit_dashboard_rollup_dirty');
async function prepared(db: Database, rows: AuditRecordRow[]) {
  await truncate(db, tables);
  await insertAuditRecords(db, rows);
  await markProjectorCurrent(db);
}
const t = (hour: number, minute = 0, second = 0, ms = 0) => new Date(Date.UTC(2026, 0, 5, hour, minute, second, ms)).toISOString();
const rows = [record('a', t(1, 10)), record('b', t(1, 50)), record('c', t(2, 0)), record('d', t(2, 59, 59, 999)), record('e', t(5, 30)), record('f', t(23, 59, 59, 999))];
const retentionDelete = (db: Database, ids: string[]) => db.transaction(async client => {
  await client.query(`SELECT set_config('xyuno.retention','on',true)`);
  await client.query('DELETE FROM business_archive.security_audit_records WHERE id=ANY($1::text[])', [ids]);
});
test('inserting audit records writes no index rows and no change log; the projector writes the hours of its batch', async () => {
  await withCaseDatabase(async db => {
    await prepared(db, rows);
    assert.deepEqual(await dirty(db), [], 'the guardrail write path (record insert and queue) does not touch the change log');
    await projectAll(db);
    assert.deepEqual(await dirty(db), hours(rows.map(row => row.request_time)));
  });
});
test('one batch appends each of its hours once; two batches append twice', async () => {
  await withCaseDatabase(async db => {
    await prepared(db, rows);
    const store = new PgDashboardIndexStore(db);
    assert.deepEqual(await store.projectBatch(1000), {claimed: 6, written: 6});
    assert.deepEqual(await dirty(db), hours(rows.map(row => row.request_time)), 'distinct hours, one row each');
    await clearLog(db);
    await prepared(db, [record('a', t(1, 10)), record('b', t(1, 50))]);
    assert.deepEqual(await store.projectBatch(1), {claimed: 1, written: 1});
    assert.deepEqual(await store.projectBatch(1), {claimed: 1, written: 1});
    assert.deepEqual(await dirty(db), [hourText(t(1)), hourText(t(1))]);
  });
});
test('a re-projection after a record update marks the hour again', async () => {
  await withCaseDatabase(async db => {
    await prepared(db, rows);
    await projectAll(db);
    await clearLog(db);
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='R3' WHERE id='d'`);
    assert.deepEqual(await dirty(db), [], 'the record update alone only queues the record');
    await projectAll(db);
    // The upsert of a changed row fires the INSERT and the UPDATE statement trigger of one statement: the hour may be logged twice.
    assert.deepEqual([...new Set(await dirty(db))], [hourText(t(2))]);
    assert.equal((await db.query<{risk_level: string}>(`SELECT risk_level FROM business_archive.security_audit_dashboard_index WHERE record_id='d'`)).rows[0].risk_level, 'R3');
  });
});
test('an update statement on index rows marks both the old and the new hour', async () => {
  await withCaseDatabase(async db => {
    await prepared(db, rows);
    await projectAll(db);
    await clearLog(db);
    await db.query(`UPDATE business_archive.security_audit_dashboard_index SET request_time=$1::timestamptz WHERE record_id='a'`, [t(9, 0)]);
    assert.deepEqual(await dirty(db), [hourText(t(1)), hourText(t(9))]);
  });
});
test('a cascade delete under xyuno.retention = on appends the hours of the deleted index rows', async () => {
  await withCaseDatabase(async db => {
    await prepared(db, rows);
    await projectAll(db);
    await clearLog(db);
    await retentionDelete(db, ['a', 'd', 'f']);
    assert.equal(Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_index')).rows[0].n), 3, 'the cascade removed the index rows');
    assert.deepEqual((await dirty(db)).sort(), [t(1), t(2), t(23)].map(hourText).sort());
    // The same without the retention setting.
    await clearLog(db);
    await db.query(`DELETE FROM business_archive.security_audit_records WHERE id='e'`);
    assert.deepEqual(await dirty(db), [hourText(t(5))]);
  });
});
test('the retention store delete (the real cleanup path) appends the hours of its batch', async () => {
  await withCaseDatabase(async db => {
    await prepared(db, rows);
    await projectAll(db);
    await clearLog(db);
    const batch = await new PgRetentionStore(db).deleteAuditBatch(new Date(t(5, 0)), 100, null);
    assert.equal(batch.records, 4, 'a, b, c, d are older than the cutoff');
    assert.deepEqual((await dirty(db)).sort(), [t(1), t(2)].map(hourText).sort());
    assert.equal(Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_index')).rows[0].n), 2);
  });
});
test('a cascade of records that were never projected appends nothing, and a rolled back write leaves no change log', async () => {
  await withCaseDatabase(async db => {
    await prepared(db, rows);
    await retentionDelete(db, ['a']);
    assert.deepEqual(await dirty(db), []);
    await assert.rejects(db.transaction(async client => {
      await client.query(`INSERT INTO business_archive.security_audit_dashboard_index(record_id,revision,projector_version,request_time,visible,r4,source,manual,work,status_detected,match_model_id,match_model_version,match_policy_ref,match_policy_version,service_code,risk,technical,dims_present,dims_risk,labels,categories,dim_labels,dim_categories,invalid_scan_result,linked,card_context,conversation,with_content)
        SELECT id,dashboard_revision,1,request_time,true,false,'cloud',false,false,false,'','','','',service_code,false,'confirmed','{}','{}','{}','{}','{}','{}',false,false,false,false,false FROM business_archive.security_audit_records WHERE id='b'`);
      assert.deepEqual(await client.query('SELECT count(*)::int n FROM business_archive.security_audit_dashboard_rollup_dirty').then(result => result.rows[0].n), 1, 'visible inside the transaction');
      throw new Error('abort');
    }), /abort/);
    assert.deepEqual(await dirty(db), [], 'the change log row rolled back with the index row');
  });
});
