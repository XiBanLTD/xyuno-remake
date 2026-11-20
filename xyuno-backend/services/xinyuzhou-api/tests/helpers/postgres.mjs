import { mkdtempSync, rmSync, chmodSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { execFileSync } from 'node:child_process';
export function temporaryPostgres() {
  const bin = process.env.XINYUZHOU_TEST_PG_BIN;
  if (!bin) throw new Error('Set XINYUZHOU_TEST_PG_BIN to a local PostgreSQL bin directory; tests only create disposable databases.');
  const root = mkdtempSync(join(tmpdir(), 'xyuno-pg-migration-'));
  chmodSync(root, 0o700);
  const data = join(root, 'data');
  const run = (name, args) => execFileSync(join(bin, name), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-locale', '-E', 'UTF8']);
    // Unix socket only, inside a private temporary directory. No TCP listener.
    run('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-o', `-h '' -k ${root} -p 5432 -c fsync=off`, '-w', 'start']);
    started = true;
  } catch (error) { rmSync(root, { recursive: true, force: true }); throw error; }
  return { config: { host: root, port: 5432, user: 'postgres', database: 'postgres' },
    // This capability is bound to the freshly created private Unix-socket cluster.
    // No caller-supplied database URL or target connection is accepted.
    restoreEndpointSchema(archive) {
      if (!started) throw new Error('Temporary PostgreSQL is closed');
      if (!isAbsolute(archive) || !statSync(archive).isFile()) throw new Error('Endpoint schema archive must be an absolute regular file');
      const fd = openSync(archive, 'r'), magic = Buffer.alloc(5);
      try { readSync(fd, magic, 0, 5, 0); } finally { closeSync(fd); }
      if (magic.toString() !== 'PGDMP') throw new Error('Endpoint schema archive must use pg_dump custom format');
      // pg_restore --schema filters entries by namespace; SCHEMA TOC entries
      // themselves have namespace '-' and are excluded. Create only these two
      // namespaces in this brand-new disposable cluster before the filtered restore.
      run('psql', ['-X', '--host', root, '--port', '5432', '--username', 'postgres', '--dbname', 'postgres',
        '--set=ON_ERROR_STOP=1', '-Atc', 'CREATE SCHEMA webapp2; CREATE SCHEMA billing']);
      run('pg_restore', ['--host', root, '--port', '5432', '--username', 'postgres', '--dbname', 'postgres',
        '--no-owner', '--no-acl', '--exit-on-error', '--single-transaction', '--schema-only',
        '--schema=webapp2', '--schema=billing', archive]);
      // Reject an unrelated archive instead of silently testing newly initialized empty schemas.
      run('psql', ['-X', '--host', root, '--port', '5432', '--username', 'postgres', '--dbname', 'postgres',
        '--set=ON_ERROR_STOP=1', '-Atc', "SELECT 'webapp2.accounts'::regclass, 'billing.wallets'::regclass"]);
    },
    close() {
      if (started) { run('pg_ctl', ['-D', data, '-w', '-m', 'immediate', 'stop']); started = false; }
      rmSync(root, { recursive: true, force: true });
    },
  };
}
