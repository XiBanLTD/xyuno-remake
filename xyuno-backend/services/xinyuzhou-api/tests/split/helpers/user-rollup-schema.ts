import type {Database} from '../../../src/data/database.js';
/** The tables of migration 0049 (user audit pre-aggregation), in the order the tests list them. */
export const userRollupTables = [
  'security_audit_user_overview', 'security_audit_user_hours', 'security_audit_user_days',
  'security_audit_user_label_hours', 'security_audit_user_label_days', 'security_audit_user_unit_hours',
] as const;
/** Takes the objects of migration 0049 away, for tests that return the schema to an earlier migration and apply the later ones again. */
export async function dropUserRollup(db: Database) {
  await db.query(`DROP TABLE IF EXISTS ${userRollupTables.map(table => 'business_archive.' + table).join(',')}`);
  await db.query('ALTER TABLE IF EXISTS business_archive.security_audit_dashboard_rollup_hours DROP COLUMN IF EXISTS users_rollup_version');
}
