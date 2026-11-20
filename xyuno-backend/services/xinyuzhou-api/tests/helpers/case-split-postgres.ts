import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,realpathSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import pg from 'pg';

const development = ['../../../../../','../../../../../../'].map(prefix=>fileURLToPath(new URL(prefix+'.runtime/dev-admin/',import.meta.url))).find(dir=>existsSync(join(dir,'socket-path')));

/** The returned capability can create or drop only the database it just allocated. */
export async function localCaseDatabase(template?:string) {
  assert.ok(development,'Missing local development PG configuration');
  const host = realpathSync(readFileSync(join(development, 'socket-path'), 'utf8').trim());
  const manager = new pg.Client({host, user: 'postgres', database: 'postgres', port: 5432});
  const database = 'xyuno_case_' + randomUUID().replaceAll('-', '');
  await manager.connect();
  try {
    const {rows: [server]} = await manager.query("SELECT current_setting('data_directory') directory, inet_server_addr() address");
    assert.equal(server.address, null);
    assert.equal(realpathSync(server.directory), realpathSync(join(development, 'pgdata')));
    let strategy='';
    if(template) {
      assert.match(template,/^xyuno_case_[a-f0-9]{32}$/);
      const source=await manager.query('SELECT datallowconn FROM pg_database WHERE datname=$1',[template]);
      assert.equal(source.rows[0]?.datallowconn,false,'Seed must be disconnected');
      // This Mac's APFS and PostgreSQL 18 support copy-on-write template clones.
      // Set it only on this test manager connection.
      await manager.query("SET file_copy_method='clone'");
      strategy=' STRATEGY FILE_COPY';
    }
    await manager.query('CREATE DATABASE ' + database + ' TEMPLATE ' + (template ?? 'template0') + strategy);
  } catch (error) {
    await manager.end(); throw error;
  }
  return {
    config: {host, database, user: 'postgres', port: 5432},
    async close() {
      try {await manager.query('DROP DATABASE ' + database + ' WITH (FORCE)');}
      finally {await manager.end();}
    },
  };
}
