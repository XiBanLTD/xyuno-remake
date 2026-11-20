import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
export async function migrateAdminAuth(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('platform.admin_auth_migrations'))",
    );
    await client.query(
      'CREATE TABLE IF NOT EXISTS platform.admin_auth_migrations(version integer PRIMARY KEY,checksum text NOT NULL)',
    );
    for (const [version, filename] of [[1, '001-admin-auth.sql'], [2, '002-admin-sms.sql'], [3, '003-admin-profile.sql'], [4, '004-admin-contact-phone.sql'], [5, '005-admin-login-phone.sql']] as const) {
      const script = readFileSync(new URL('../../migrations/' + filename, import.meta.url), 'utf8');
      const checksum = createHash('sha256').update(script).digest('hex');
      const existing = await client.query(
        'SELECT checksum FROM platform.admin_auth_migrations WHERE version=$1', [version],
      );
      if (existing.rowCount) {
        if (existing.rows[0].checksum !== checksum)
          throw Error('Recorded admin auth migration checksum differs');
        continue;
      }
      await client.query(script);
      await client.query('INSERT INTO platform.admin_auth_migrations VALUES($1,$2)', [version, checksum]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
