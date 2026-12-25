import assert from 'node:assert/strict';
import test from 'node:test';
import {withCaseDatabase} from './helpers/property.js';
// Migration 0046: table-level autovacuum_vacuum_scale_factor for the tables retention deletes from (requirement 18); migration 0049 gives its tables the same parameter.
const TABLES = [
  'late_audit_links', 'moderation_metric_facts', 'moderation_request_bindings', 'moderation_requests',
  'security_audit_dashboard_index', 'security_audit_dashboard_projection', 'security_audit_dashboard_queue',
  'security_audit_dashboard_rollup', 'security_audit_dashboard_rollup_dirty', 'security_audit_dashboard_rollup_users',
  'security_audit_records',
  // Migration 0049: the user audit pre-aggregation, rewritten by the hour and the day (the check is the 0046 one, applied to the later tables).
  'security_audit_user_days', 'security_audit_user_hours', 'security_audit_user_label_days', 'security_audit_user_label_hours',
  'security_audit_user_overview', 'security_audit_user_unit_hours',
];
test('migration 0046 sets autovacuum_vacuum_scale_factor on exactly the listed tables and no other storage parameter', async () => {
  await withCaseDatabase(async db => {
    const {rows} = await db.query<{relname: string; reloptions: string[]}>(
      `SELECT c.relname, c.reloptions FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.reloptions IS NOT NULL AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
        ORDER BY c.relname`);
    // Every user relation with storage parameters carries the one parameter, and those relations are the listed tables.
    assert.deepEqual(rows.map(row => row.relname), TABLES);
    for (const row of rows) assert.deepEqual(row.reloptions, ['autovacuum_vacuum_scale_factor=0.01'], row.relname);
    // The test fixture itself sets default_transaction_read_only on the database; only autovacuum settings matter here.
    assert.equal((await db.query(
      `SELECT 1 FROM pg_db_role_setting s, unnest(s.setconfig) AS setting WHERE setting LIKE 'autovacuum%'`)).rowCount, 0,
    'no database-level autovacuum setting');
  });
});
