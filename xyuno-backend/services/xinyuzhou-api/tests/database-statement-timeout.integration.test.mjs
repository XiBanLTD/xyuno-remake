import { test } from 'node:test';
import assert from 'node:assert/strict';
import { temporaryPostgres } from './helpers/postgres.mjs';
import { Database, databaseError } from '../src/data/database.js';
import { BusinessError } from '../src/shared/errors.js';
import { businessAdminPostgres } from '../src/runtime/server.js';

test('databaseError maps 57014 to query_timeout and keeps the existing mappings', () => {
  const timeout = databaseError(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }), 'query');
  assert.ok(timeout instanceof BusinessError);
  assert.deepEqual([timeout.status, timeout.code, timeout.message], [503, 'query_timeout', '查询范围过大，请缩小时间范围或增加筛选条件后重试。']);
  // Drizzle wraps the pg error as cause.
  const wrapped = databaseError(new Error('Failed query', { cause: Object.assign(new Error('x'), { code: '57014' }) }), 'query');
  assert.equal(wrapped.code, 'query_timeout');
  const busy = databaseError(Object.assign(new Error('x'), { code: '53300' }), 'query');
  assert.deepEqual([busy.status, busy.code, busy.details.reason], [503, 'database_unavailable', 'resource_busy']);
  const lost = databaseError(Object.assign(new Error('x'), { code: '08006' }), 'query');
  assert.deepEqual([lost.code, lost.details.reason], ['database_unavailable', 'connection_unavailable']);
  const syntax = Object.assign(new Error('x'), { code: '42601' });
  assert.equal(databaseError(syntax, 'query'), syntax);
  const business = new BusinessError(409, 'conflict', 'x');
  assert.equal(databaseError(business, 'query'), business);
});

test('business-admin connection settings add the idle transaction timeout and keep existing options', async t => {
  const option = '-c idle_in_transaction_session_timeout=30000';
  assert.equal(businessAdminPostgres('postgres://u:p%40w@h:5432/db'), `postgres://u:p%40w@h:5432/db?options=${encodeURIComponent(option).replace(/%20/g, '+')}`);
  assert.deepEqual(businessAdminPostgres('postgres://h/db', 6), { connectionString: `postgres://h/db?options=${encodeURIComponent(option).replace(/%20/g, '+')}`, max: 6 });
  const merged = businessAdminPostgres('postgres://h/db?sslmode=disable&options=-c%20search_path%3Dx');
  assert.equal(new URL(merged).searchParams.get('options'), `-c search_path=x ${option}`);
  assert.equal(new URL(merged).searchParams.get('sslmode'), 'disable');
  assert.deepEqual(businessAdminPostgres({ host: 'h', options: '-c lock_timeout=5000' }, 3),
    { host: 'h', max: 3, options: `-c lock_timeout=5000 ${option}` });
  assert.throws(() => businessAdminPostgres('host=h dbname=db'), /postgres:\/\/ URL/);

  const pg = temporaryPostgres();
  t.after(() => pg.close());
  const show = async (config, name = 'idle_in_transaction_session_timeout') => {
    const db = new Database(config, 'public');
    try { return (await db.query(`SHOW ${name}`)).rows[0][name]; } finally { await db.close(); }
  };
  assert.equal(await show(businessAdminPostgres(pg.config)), '30s');
  assert.equal(await show(businessAdminPostgres({ ...pg.config, options: '-c lock_timeout=5000' }), 'lock_timeout'), '5s');
  const url = `postgres://postgres@/postgres?host=${encodeURIComponent(pg.config.host)}&port=5432&options=${encodeURIComponent('-c lock_timeout=7000')}`;
  assert.equal(await show(businessAdminPostgres(url)), '30s');
  assert.equal(await show(businessAdminPostgres(url), 'lock_timeout'), '7s');
  // Other roles keep the server default.
  assert.equal(await show(pg.config), '0');
});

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
    error => error instanceof BusinessError && error.status === 503 && error.code === 'query_timeout' &&
      error.message === '查询范围过大，请缩小时间范围或增加筛选条件后重试。');

  // Without the option a sleep longer than the earlier timeout completes.
  await db.transaction(client => client.query('SELECT pg_sleep(1.2)'));

  for (const statementTimeoutMs of [0, -1, 1.5, Number.NaN])
    await assert.rejects(db.transaction(timeout, { statementTimeoutMs }), /statementTimeoutMs must be a positive integer/);
});
