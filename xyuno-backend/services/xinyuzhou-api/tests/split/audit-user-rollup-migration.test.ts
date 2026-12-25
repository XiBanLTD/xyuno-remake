import assert from 'node:assert/strict';
import test from 'node:test';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {withCaseDatabase} from './helpers/property.js';
import {dropUserRollup, userRollupTables} from './helpers/user-rollup-schema.js';
// Migration 0049: the tables of the user audit pre-aggregation and the user version column of the built-hour marker (PG9 design, 3.2, decision D3).
const columnsOf = async (db: Parameters<Parameters<typeof withCaseDatabase>[0]>[0], table: string) => (await db.query<{column_name: string; data_type: string; is_nullable: string; column_default: string | null}>(
  `SELECT column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema='business_archive' AND table_name=$1 ORDER BY ordinal_position`, [table])).rows;
const counts = ['record_count', 'risk_count', 'cloud_count', 'publication_count', 'rejected_count', 'input_count', 'output_count', 'unknown_count', 'realtime_count'];
test('migration 0049 creates the six tables with their columns and is registered', async () => {
  await withCaseDatabase(async db => {
    assert.equal((await db.query('SELECT 1 FROM business_archive.migrations WHERE version=49')).rowCount, 1);
    const names = (await db.query<{tablename: string}>(
      `SELECT tablename FROM pg_tables WHERE schemaname='business_archive' AND tablename LIKE 'security_audit_user_%' ORDER BY tablename`)).rows.map(row => row.tablename);
    assert.deepEqual(names, [...userRollupTables].sort());
    const shape = async (table: string) => (await columnsOf(db, table)).map(column => column.column_name);
    assert.deepEqual(await shape('security_audit_user_overview'), ['hour', 'level', 'tenant_id', 'r4', 'linked', 'service_code', 'pub_status', 'n', 'risk_n']);
    assert.deepEqual(await shape('security_audit_user_hours'), ['hour', 'tenant_id', 'account_id', 'r4', ...counts, 'last_time']);
    assert.deepEqual(await shape('security_audit_user_days'), ['day', 'tenant_id', 'account_id', 'r4', ...counts, 'last_time']);
    assert.deepEqual(await shape('security_audit_user_label_hours'), ['hour', 'tenant_id', 'account_id', 'r4', 'label', 'n', 'first_time', 'first_id', 'first_ord']);
    assert.deepEqual(await shape('security_audit_user_label_days'), ['day', 'tenant_id', 'account_id', 'r4', 'label', 'n', 'first_time', 'first_id', 'first_ord']);
    assert.deepEqual(await shape('security_audit_user_unit_hours'), ['hour', 'tenant_id', 'account_id', 'r4', 'unit']);
    assert.equal((await columnsOf(db, 'security_audit_user_days'))[0].data_type, 'date');
    assert.equal((await columnsOf(db, 'security_audit_user_unit_hours'))[4].data_type, 'jsonb');
    // Only the two nullable columns of the overview may be NULL.
    for (const table of userRollupTables) for (const column of await columnsOf(db, table))
      assert.equal(column.is_nullable === 'YES', table === 'security_audit_user_overview' && ['tenant_id', 'pub_status'].includes(column.column_name), table + '.' + column.column_name);
    const indexes = (await db.query<{tablename: string; indexname: string}>(
      `SELECT tablename,indexname FROM pg_indexes WHERE schemaname='business_archive' AND tablename LIKE 'security_audit_user_%' ORDER BY tablename,indexname`)).rows;
    assert.deepEqual(indexes.map(row => row.indexname), [
      'security_audit_user_days_pkey', 'security_audit_user_days_tenant',
      'security_audit_user_hours_pkey', 'security_audit_user_hours_tenant',
      'security_audit_user_label_days_day', 'security_audit_user_label_days_user',
      'security_audit_user_label_hours_hour', 'security_audit_user_label_hours_user',
      'security_audit_user_overview_hour', 'security_audit_user_overview_tenant',
      'security_audit_user_unit_hours_hour', 'security_audit_user_unit_hours_user',
    ]);
  });
});
test('the marker has a user version that starts at 0 and leaves the dashboard versions of existing markers alone', async () => {
  await withCaseDatabase(async db => {
    const column = (await columnsOf(db, 'security_audit_dashboard_rollup_hours')).find(item => item.column_name === 'users_rollup_version')!;
    assert.deepEqual({type: column.data_type, nullable: column.is_nullable, default: column.column_default}, {type: 'integer', nullable: 'NO', default: '0'});
    // Back to the state after 0048 with two markers, then the migration again.
    await dropUserRollup(db);
    await db.query('DELETE FROM business_archive.migrations WHERE version>=49');
    await db.query(`INSERT INTO business_archive.security_audit_dashboard_rollup_hours(hour,rollup_version,projector_version,built_at)
      VALUES('2026-03-01T10:00Z',1,1,'2026-03-01T12:00Z'),('2026-03-01T11:00Z',0,1,'2026-03-01T12:30Z')`);
    await migrateCaseSchema(db);
    assert.deepEqual((await db.query(
      `SELECT to_char(hour AT TIME ZONE 'UTC','HH24') AS hour,rollup_version,projector_version,users_rollup_version,to_char(built_at AT TIME ZONE 'UTC','HH24:MI') AS built
       FROM business_archive.security_audit_dashboard_rollup_hours ORDER BY hour`)).rows,
    [{hour: '10', rollup_version: 1, projector_version: 1, users_rollup_version: 0, built: '12:00'}, {hour: '11', rollup_version: 0, projector_version: 1, users_rollup_version: 0, built: '12:30'}]);
    for (const table of userRollupTables) assert.equal(Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.${table}`)).rows[0].n), 0, table);
  });
});
test('the tables follow the built-hour marker, and the overview keeps level and tenant together', async () => {
  await withCaseDatabase(async db => {
    const hour = '2026-03-01T10:00:00Z';
    await db.query('INSERT INTO business_archive.security_audit_dashboard_rollup_hours(hour,rollup_version,projector_version) VALUES($1,1,1)', [hour]);
    await db.query(`INSERT INTO business_archive.security_audit_user_overview(hour,level,tenant_id,r4,linked,service_code,pub_status,n,risk_n) VALUES
      ($1,'all',NULL,false,true,'svc',NULL,3,1),($1,'tenant','t1',false,true,'card_publication_review','rejected',2,0)`, [hour]);
    await db.query(`INSERT INTO business_archive.security_audit_user_hours VALUES($1,'t1','a1',false,${counts.map((_, i) => i + 1).join(',')},$1)`, [hour]);
    await db.query(`INSERT INTO business_archive.security_audit_user_days VALUES('2026-03-01','t1','a1',false,${counts.map((_, i) => i + 1).join(',')},$1)`, [hour]);
    await db.query(`INSERT INTO business_archive.security_audit_user_label_hours VALUES($1,'t1','a1',false,$2,2,$1,'x',1)`, [hour, 'x'.repeat(5000)]);
    await db.query(`INSERT INTO business_archive.security_audit_user_label_days VALUES('2026-03-01','t1','a1',false,'l',2,$1,'x',1)`, [hour]);
    await db.query(`INSERT INTO business_archive.security_audit_user_unit_hours VALUES($1,'t1','a1',false,$2::jsonb)`, [hour, JSON.stringify(['input', ['request', 'r'.repeat(5000)]])]);
    // Level and tenant belong together.
    await assert.rejects(db.query(`INSERT INTO business_archive.security_audit_user_overview VALUES($1,'all','t1',false,true,'svc',NULL,1,0)`, [hour]), {code: '23514'});
    await assert.rejects(db.query(`INSERT INTO business_archive.security_audit_user_overview VALUES($1,'tenant',NULL,false,true,'svc',NULL,1,0)`, [hour]), {code: '23514'});
    await assert.rejects(db.query(`INSERT INTO business_archive.security_audit_user_overview VALUES($1,'other',NULL,false,true,'svc',NULL,1,0)`, [hour]), {code: '23514'});
    // A user, an hour and an R4 flag are one row.
    await assert.rejects(db.query(`INSERT INTO business_archive.security_audit_user_hours VALUES($1,'t1','a1',false,${counts.map(() => 0).join(',')},$1)`, [hour]), {code: '23505'});
    // An hour that is not built has no rows.
    await assert.rejects(db.query(`INSERT INTO business_archive.security_audit_user_hours VALUES('2026-03-01T11:00Z','t1','a1',false,${counts.map(() => 0).join(',')},$1)`, [hour]), {code: '23503'});
    // Removing the marker removes the hour from every hour table.
    await db.query('DELETE FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1', [hour]);
    for (const table of ['security_audit_user_overview', 'security_audit_user_hours', 'security_audit_user_label_hours', 'security_audit_user_unit_hours'])
      assert.equal(Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.${table}`)).rows[0].n), 0, table);
    // The day tables hold no hour and stay.
    assert.equal(Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_user_days')).rows[0].n), 1);
  });
});
test('every new table has the autovacuum scale factor of 0046 and nothing else', async () => {
  await withCaseDatabase(async db => {
    const rows = (await db.query<{relname: string; reloptions: string[]}>(
      `SELECT relname,reloptions FROM pg_class WHERE relnamespace='business_archive'::regnamespace AND relkind='r' AND relname LIKE 'security_audit_user_%' ORDER BY relname`)).rows;
    assert.deepEqual(rows.map(row => row.relname), [...userRollupTables].sort());
    for (const row of rows) assert.deepEqual(row.reloptions, ['autovacuum_vacuum_scale_factor=0.01'], row.relname);
  });
});
