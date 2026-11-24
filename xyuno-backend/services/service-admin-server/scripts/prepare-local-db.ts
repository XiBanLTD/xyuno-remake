// From this workspace: bun xyuno-backend/services/service-admin-server/scripts/prepare-local-db.ts
// For the first run set XYUNO_TEST_PYTHON to a Python with psycopg and cryptography,
// and XYUNO_LEGACY_APPS to the reference xyuno/apps directory. Later runs only need Bun.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';
import { migrateAdminAuth } from '../src/data/admin-auth-migration.js';
import { bootstrapLegacyPlatform } from '../tests/helpers/legacy-platform.js';

const dev = resolve(import.meta.dir, '../../../../.runtime/dev-admin');
const configFile = join(dev, 'service-admin.json');
const config = JSON.parse(readFileSync(configFile, 'utf8'));
const host = readFileSync(join(dev, 'socket-path'), 'utf8').trim();
const database = 'xyuno_service_admin_local';
if (!/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/.test(host) || config.postgres.host !== host
    || !['postgres', database].includes(config.postgres.database))
  throw Error('Expected workspace development socket and service database');
const connection = { host, port: 5432, user: 'postgres' };
const catalog = new Pool({ ...connection, database: 'postgres', max: 1 });
const local = new Pool({ ...connection, database });
const state = join(dev, database);
const lock = await catalog.connect();
try {
  const directory = (await lock.query('SHOW data_directory')).rows[0].data_directory;
  if (realpathSync(directory) !== realpathSync(join(dev, 'pgdata'))) throw Error('Unexpected PostgreSQL cluster');
  await lock.query("SELECT pg_advisory_lock(hashtext('xyuno_service_admin_local.prepare'))");
  if (!(await lock.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount)
    await lock.query('CREATE DATABASE xyuno_service_admin_local TEMPLATE template0');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const objects = await local.query("SELECT to_regclass('platform.local_fixture_versions') AS versions");
  if (!objects.rows[0].versions) {
    await bootstrapLegacyPlatform(local, state, { ...connection, database });
    await local.query('CREATE TABLE platform.local_fixture_versions(version integer PRIMARY KEY)');
  }
  await migrateAdminAuth(local);
  await local.query(readFileSync(new URL('./service-admin-demo.sql', import.meta.url), 'utf8'));
  // Optional: set business-admin-username.txt in this development environment to
  // preserve its existing password login when provisioning an isolated database.
  const loginFile = join(dev, 'business-admin-username.txt');
  if (existsSync(loginFile) && !(await local.query('SELECT 1 FROM platform.local_fixture_versions WHERE version=2')).rowCount) {
    const login = readFileSync(loginFile, 'utf8').trim();
    const { rows: [identity] } = await lock.query(`
      SELECT to_jsonb(a) AS account, p.username, p.password_hash, to_jsonb(d) AS plan
      FROM platform.admin_login_profiles p
      JOIN platform.accounts a ON a.id=p.account_id
      LEFT JOIN platform.dealer_plans d ON d.dealer_id=a.id
      WHERE p.username=$1 AND p.password_hash IS NOT NULL AND a.parent_id='root' AND a.id<>'root'`, [login]);
    if (!identity) throw Error('Existing local administrator password profile was not found');
    const client = await local.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO platform.accounts(id,name,role,parent_id,disabled) VALUES ($1,$2,$3,$4,$5)',
        [identity.account.id, identity.account.name, identity.account.role, identity.account.parent_id, identity.account.disabled]);
      await client.query('INSERT INTO platform.admin_login_profiles(account_id,username,password_hash) VALUES ($1,$2,$3)',
        [identity.account.id, identity.username, identity.password_hash]);
      if (identity.plan) await client.query(
        'INSERT INTO platform.dealer_plans SELECT * FROM jsonb_populate_record(NULL::platform.dealer_plans,$1)', [identity.plan]);
      await client.query('INSERT INTO platform.local_fixture_versions VALUES (2)');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  if (config.postgres.database !== database) {
    config.postgres.database = database;
    writeFileSync(configFile + '.new', JSON.stringify(config) + '\n', { mode: 0o600 });
    renameSync(configFile + '.new', configFile);
  }
  console.log('开发管理配置已指向 ' + database + '。');
} finally {
  await local.end();
  lock.release(true);
  await catalog.end();
}
