import { test } from 'node:test';
import assert from 'node:assert/strict';
import { temporaryPostgres } from './helpers/postgres.mjs';
import { Database } from '../src/data/database.js';

test('transaction statementTimeoutMs applies only inside its own transaction', async t => {
  const pg = temporaryPostgres();
  const db = new Database({ ...pg.config, max: 1 }, 'public');
  t.after(async () => { await db.close(); pg.close(); });
  const timeout = client => client.query('SHOW statement_timeout').then(r => r.rows[0].statement_timeout);
  const defaultTimeout = await db.query('SHOW statement_timeout').then(r => r.rows[0].statement_timeout);
  assert.equal(defaultTimeout, '0');

  assert.equal(await db.transaction(timeout, { statementTimeoutMs: 1500 }), '1500ms');
  assert.equal(await db.transaction(timeout, { statementTimeoutMs: 1500, readOnlySnapshot: true }), '1500ms');
  // The pool has one connection, so this proves SET LOCAL did not leak to the reused connection.
  assert.equal(await db.transaction(timeout), defaultTimeout);
  assert.equal(await db.query('SHOW statement_timeout').then(r => r.rows[0].statement_timeout), defaultTimeout);

  await assert.rejects(db.transaction(client => client.query('SELECT pg_sleep(2)'), { statementTimeoutMs: 1000, readOnlySnapshot: true }),
    error => error.code === '57014');
  // Without the option a sleep longer than the earlier timeout completes.
  await db.transaction(client => client.query('SELECT pg_sleep(1.2)'));

  for (const statementTimeoutMs of [0, -1, 1.5, Number.NaN])
    await assert.rejects(db.transaction(timeout, { statementTimeoutMs }), /statementTimeoutMs must be a positive integer/);
});
