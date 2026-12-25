import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {withCaseDatabase} from './helpers/property.js';
import {dropUserRollup} from './helpers/user-rollup-schema.js';
// Migration 0045: tables, change-log triggers and the initial dirty hours of the dashboard hourly pre-aggregation.
const dirty = async (db: Database) => (await db.query<{hour: string}>(
  `SELECT to_char(hour AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI') AS hour FROM business_archive.security_audit_dashboard_rollup_dirty ORDER BY id`)).rows.map(row => row.hour);
const insertRecord = (db: Database, id: string, time: string) => db.query(
  `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw)
   VALUES($1,'req-'||$1,'svc',$2::timestamptz,'{}'::jsonb)`, [id, time]);
const indexRow = (id: string, time: string) => `('${id}',1,1,'${time}'::timestamptz,true,false,'cloud',false,false,false,'','','','','svc',false,'unknown',
  '{}','{}','{}','{}','{}'::jsonb,'{}'::jsonb,false,false,false,false,false)`;
const insertIndex = (db: Database, ...rows: [string, string][]) => db.query(`INSERT INTO business_archive.security_audit_dashboard_index(
  record_id,revision,projector_version,request_time,visible,r4,source,manual,work,status_detected,
  match_model_id,match_model_version,match_policy_ref,match_policy_version,service_code,risk,technical,
  dims_present,dims_risk,labels,categories,dim_labels,dim_categories,invalid_scan_result,linked,card_context,conversation,with_content)
  VALUES ${rows.map(([id, time]) => indexRow(id, time)).join(',')}`);
const clearDirty = (db: Database) => db.query('DELETE FROM business_archive.security_audit_dashboard_rollup_dirty');
test('migration 0045 creates the pre-aggregation tables and the three statement-level triggers', async () => {
  await withCaseDatabase(async db => {
    const tables = (await db.query<{tablename: string}>(
      `SELECT tablename FROM pg_tables WHERE schemaname='business_archive' AND tablename LIKE 'security_audit_dashboard_rollup%' ORDER BY tablename`)).rows.map(row => row.tablename);
    assert.deepEqual(tables, ['security_audit_dashboard_rollup', 'security_audit_dashboard_rollup_dirty', 'security_audit_dashboard_rollup_hours', 'security_audit_dashboard_rollup_users']);
    const triggers = (await db.query<{tgname: string; tgtype: number}>(
      `SELECT tgname,tgtype FROM pg_trigger WHERE tgrelid='business_archive.security_audit_dashboard_index'::regclass AND tgname LIKE 'rollup_dirty_%' ORDER BY tgname`)).rows;
    assert.deepEqual(triggers.map(row => row.tgname), ['rollup_dirty_delete', 'rollup_dirty_insert', 'rollup_dirty_update']);
    // tgtype bit 0 is FOR EACH ROW: all three are statement-level.
    assert.ok(triggers.every(row => (row.tgtype & 1) === 0));
    await assert.rejects(db.query(`INSERT INTO business_archive.security_audit_dashboard_rollup(hour,level,r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version,segment,stats)
      VALUES('2026-01-01T00:00Z','all',false,'cloud','','','','','input','{}')`), {code: '23503'});
  });
});
test('the initial dirty hours are the distinct hours of the index rows that existed before the migration', async () => {
  await withCaseDatabase(async db => {
    // Back to the state after 0044, with index rows in two hours (three rows in the first one).
    await dropUserRollup(db);
    await db.query(`DROP TABLE business_archive.security_audit_dashboard_user_days, business_archive.security_audit_dashboard_rollup, business_archive.security_audit_dashboard_rollup_users,
      business_archive.security_audit_dashboard_rollup_dirty, business_archive.security_audit_dashboard_rollup_hours`);
    await db.query('DROP FUNCTION business_archive.mark_dashboard_rollup_dirty() CASCADE');
    // Migrations after 0045 only touch objects of this migration or their storage parameters; they run again with it.
    await db.query('DELETE FROM business_archive.migrations WHERE version>=45');
    for (const [id, time] of [['a', '2026-03-01T10:05Z'], ['b', '2026-03-01T10:59:59Z'], ['c', '2026-03-01T10:30Z'], ['d', '2026-03-01T12:00Z']]) await insertRecord(db, id, time);
    await insertIndex(db, ['a', '2026-03-01T10:05Z'], ['b', '2026-03-01T10:59:59Z'], ['c', '2026-03-01T10:30Z'], ['d', '2026-03-01T12:00Z']);
    await migrateCaseSchema(db);
    assert.deepEqual((await dirty(db)).sort(), ['2026-03-01T10:00', '2026-03-01T12:00']);
  });
});
test('index writes append the touched hours once per statement, and cascaded deletes are marked too', async () => {
  await withCaseDatabase(async db => {
    for (const [id, time] of [['a', '2026-03-01T10:05Z'], ['b', '2026-03-01T10:40Z'], ['c', '2026-03-01T13:00Z']]) await insertRecord(db, id, time);
    await clearDirty(db);
    await insertIndex(db, ['a', '2026-03-01T10:05Z'], ['b', '2026-03-01T10:40Z'], ['c', '2026-03-01T13:00Z']);
    assert.deepEqual((await dirty(db)).sort(), ['2026-03-01T10:00', '2026-03-01T13:00']);
    await clearDirty(db);
    await db.query(`UPDATE business_archive.security_audit_dashboard_index SET risk=true WHERE record_id='b'`);
    assert.deepEqual(await dirty(db), ['2026-03-01T10:00', '2026-03-01T10:00']);
    await clearDirty(db);
    await db.query(`UPDATE business_archive.security_audit_dashboard_index SET request_time='2026-03-01T11:10Z' WHERE record_id='b'`);
    assert.deepEqual((await dirty(db)).sort(), ['2026-03-01T10:00', '2026-03-01T11:00']);
    await clearDirty(db);
    // An update that matches no row still fires the statement trigger but appends nothing.
    await db.query(`UPDATE business_archive.security_audit_dashboard_index SET risk=true WHERE record_id='none'`);
    assert.deepEqual(await dirty(db), []);
    // Deleting the audit record cascades to the index row, and the statement trigger fires for the cascaded delete.
    await db.query(`DELETE FROM business_archive.security_audit_records WHERE id='c'`);
    assert.deepEqual(await dirty(db), ['2026-03-01T13:00']);
    await clearDirty(db);
    // Also in the retention transaction, which marks itself with xyuno.retention.
    await db.transaction(async client => {
      await client.query("SELECT set_config('xyuno.retention','on',true)");
      await client.query(`DELETE FROM business_archive.security_audit_records WHERE id='a'`);
    });
    assert.deepEqual(await dirty(db), ['2026-03-01T10:00']);
  });
});
