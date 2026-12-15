import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,realpathSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import pg from 'pg';

const development = ['../../../../../','../../../../../../'].map(prefix=>fileURLToPath(new URL(prefix+'.runtime/dev-admin/',import.meta.url))).find(dir=>existsSync(join(dir,'socket-path')));

const allocated = new Set<string>();

/** The returned capability can create or drop only the database it just allocated. */
export async function localCaseDatabase(template?:string) {
  const loopback = process.env.XYUNO_CASE_TEST_LOOPBACK === '1';
  if (!loopback) assert.ok(development,'Missing local development PG configuration');
  const host = loopback ? '127.0.0.1' : realpathSync(readFileSync(join(development!, 'socket-path'), 'utf8').trim());
  const connection = {host, ...(loopback ? {} : {user: 'postgres'}), port: 5432};
  const manager = new pg.Client({...connection, database: 'postgres'});
  const database = 'xyuno_case_' + randomUUID().replaceAll('-', '');
  await manager.connect();
  try {
    const {rows: [server]} = await manager.query("SELECT current_setting('data_directory') directory, inet_server_addr() address");
    if (loopback) assert.equal(server.address, '127.0.0.1');
    else {
      assert.equal(server.address, null);
      assert.equal(realpathSync(server.directory), realpathSync(join(development!, 'pgdata')));
    }
    let strategy='';
    if(template) {
      assert.match(template,/^xyuno_case_[a-f0-9]{32}$/);
      assert.ok(allocated.has(template), 'Template must be allocated by this helper');
      const source=await manager.query('SELECT datallowconn FROM pg_database WHERE datname=$1',[template]);
      assert.equal(source.rows[0]?.datallowconn,false,'Seed must be disconnected');
      // This Mac's APFS and PostgreSQL 18 support copy-on-write template clones.
      // Set it only on this test manager connection.
      if (!loopback) {
        await manager.query("SET file_copy_method='clone'");
        strategy=' STRATEGY FILE_COPY';
      }
    }
    await manager.query('CREATE DATABASE ' + database + ' TEMPLATE ' + (template ?? 'template0') + strategy);
  } catch (error) {
    await manager.end(); throw error;
  }
  allocated.add(database);
  return {
    config: {...connection, database},
    async close() {
      try {
        assert.ok(allocated.has(database), 'Database already closed');
        await manager.query('DROP DATABASE ' + database + ' WITH (FORCE)');
        allocated.delete(database);
      }
      finally {await manager.end();}
    },
  };
}
