/** Restore only business namespaces, without credentials from the platform schema, into a freshly allocated test DB. */
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {localCaseDatabase} from '../tests/helpers/case-split-postgres.ts';
import {Database} from '../src/data/database.ts';
import {migrateComponent, withMigrationLock} from '../src/data/migrations/runner.ts';
import {components} from '../src/data/migrations/manifest.ts';

export async function restoreCaseSource() {
  const target = await localCaseDatabase();
  const {config} = target;
  const db = new Database(config,'webapp2');
  try {
    await db.pool.query('CREATE SCHEMA webapp2; CREATE SCHEMA billing');
    const archive = fileURLToPath(new URL('../../../../.runtime/local-db-upgrade-20261117/source.dump', import.meta.url));
    execFileSync('pg_restore', ['--host', config.host, '--port', '5432', '--username', 'postgres',
      '--dbname',config.database,'--no-owner','--no-acl','--exit-on-error','--single-transaction',
      '--schema=webapp2','--schema=billing',archive], {stdio:['ignore','ignore','pipe']});
    await db.transaction(async client => {
      for (const component of ['core','product']) {
        const file = new URL('../backend/migrations/local-copy-20261117-'+component+'.sql', import.meta.url);
        await client.query(readFileSync(file,'utf8'));
      }
    });
    await withMigrationLock(db, async guard => {
      for (const component of components) {
        await guard();
        await db.transaction(c=>migrateComponent(c, component, component==='billing'?'billing':'webapp2'));
      }
    });
    // This isolated clone is used exclusively by migration tests. No application worker starts here.
    return target;
  } catch (error) {
    await target.close(); throw error;
  } finally {await db.close();}
}
