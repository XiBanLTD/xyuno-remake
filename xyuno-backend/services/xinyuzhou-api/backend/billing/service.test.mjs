import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Database } from '../../src/runtime/legacy-database.js';
import { BillingService } from '../../src/runtime/billing.js';
import { localPilotDatabase } from '../../tests/helpers/local-pilot-database.mjs';
import { temporaryPostgres } from '../../tests/helpers/postgres.mjs';

test('authoritative billing uses isolated PostgreSQL, immutable snapshots and atomic wallet reservations', async (t) => {
  const container = 'billing-test-' + randomUUID().slice(0, 8);
  const password = randomBytes(20).toString('hex');
  let db;
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, POSTGRES_PASSWORD: password } }).trim();
  let connection;
  if (process.env.XINYUZHOU_TEST_PG_BIN || process.env.XYUNO_PILOT_LOCAL_PG === '1') {
    const postgres = process.env.XYUNO_PILOT_LOCAL_PG === '1' ? await localPilotDatabase() : temporaryPostgres();
    t.after(async () => { await db?.close(); await postgres.close(); });
    connection = postgres.config;
  } else {
    t.after(async () => { await db?.close(); docker('rm', '-f', container); });
    docker('run', '--rm', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD', '--tmpfs', '/var/lib/postgresql/data', '-p', '127.0.0.1::5432', 'postgres:17-alpine');
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try { docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'); ready = true; break; } catch { await delay(100); }
    }
    assert.ok(ready);
    const port = Number(docker('port', container, '5432/tcp').split(':').at(-1));
    connection = { host: '127.0.0.1', port, user: 'postgres', password, database: 'postgres' };
  }
  db = new Database(connection, 'isolated_business');
  const schema = 'isolated_billing';
  const billing = new BillingService(db, { schema });
  await billing.migrate(); await billing.migrate();
  const owner = (name) => ({ tenant_id: 'test-tenant', upstream_user_id: name });
  const invoke = async (name, args) => (await db.query(`SELECT ${schema}.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) value`, args)).rows[0].value;
  const reserve = (u, id, model, chars = 0, purpose = 'user') => invoke('reserve', ['test-tenant', u, id, 'fp:' + id, model, chars, purpose, 'job-1']);
  const finish = (u, id, outcome, chars = null, usage = null, input = null, reason = '') => invoke('finish', ['test-tenant', u, id, outcome, chars, usage && JSON.stringify(usage), input, reason]);
  await t.test('default-free executions and transaction rollback never invent a balance', async () => {
    assert.equal((await reserve('free', 'r1', 'unconfigured')).execution.reserved, 0);
    const observed = {prompt_tokens:10,completion_tokens:2,total_tokens:12};
    const free = await finish('free', 'r1', 'success', 20, observed);
    assert.equal(free.execution.charged, 0);
    assert.deepEqual(free.execution.usage, observed);
    await assert.rejects(db.transaction(async (client) => {
      await billing.credit(owner('free'), { operationId: 'rolled-back', amount: 50, reason: 'sandbox', client });
      throw new Error('rollback');
    }));
    assert.equal((await billing.wallet(owner('free'))).balance, 0);
  });
  await t.test('per-success rate snapshots survive edits, cap charges and replay safely', async () => {
    await billing.setPrice('fixed', { mode: 'per_success', unit_price: 100, max_charge: 80, revision: 0 }, 'admin');
    const credit = { operationId: 'credit', amount: 1000, reason: 'sandbox' };
    await billing.credit(owner('fixed'), credit);
    assert.equal((await billing.credit(owner('fixed'), credit)).replay, true);
    await assert.rejects(billing.credit(owner('fixed'), { ...credit, amount: 1001 }), { code: 'idempotency_conflict' });
    await reserve('fixed', 'r1', 'fixed');
    assert.equal((await billing.wallet(owner('fixed'))).held, 80);
    await billing.setPrice('fixed', { mode: 'per_success', unit_price: 500, max_charge: 500, revision: 1 }, 'admin');
    const settled = await finish('fixed', 'r1', 'success', 9);
    assert.equal(settled.execution.charged, 80);
    assert.equal(settled.execution.capped, true);
    assert.equal(settled.execution.price.unit_price, 100);
    assert.equal((await finish('fixed', 'r1', 'success', 9)).replay, true);
    assert.equal((await billing.wallet(owner('fixed'))).balance, 920);
    assert.equal((await finish('fixed', 'r1', 'success', 10)).code, 'billing_already_finalized');
    await assert.rejects(db.query(`UPDATE ${schema}.entries SET amount=1`));
    await assert.rejects(db.query(`UPDATE ${schema}.executions SET price='{}'`));
    await assert.rejects(billing.setPrice('mixed', { mode: 'tokens', unit_price: 1, input_price: 1, max_charge: 10, revision: 0 }, 'admin'));
  });
  await t.test('parallel reservations cannot overspend and cancellation releases held funds', async () => {
    await billing.setPrice('parallel', { mode: 'per_success', unit_price: 100, max_charge: 100, revision: 0 }, 'admin');
    await billing.credit(owner('parallel'), { operationId: 'credit', amount: 250, reason: 'sandbox' });
    const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => reserve('parallel', `r${i}`, 'parallel')));
    const accepted = responses.filter((r) => r.ok);
    assert.equal(accepted.length, 2);
    assert.ok(responses.filter((r) => !r.ok).every((r) => r.code === 'insufficient_balance'));
    await assert.rejects(billing.debit(owner('parallel'), { operationId: 'too-much', amount: 51, reason: 'purchase' }), { code: 'insufficient_balance' });
    for (const r of accepted) await finish('parallel', r.execution.request_id, 'cancelled');
    assert.deepEqual(await billing.wallet(owner('parallel')), { balance: 250, held: 0, available: 250, currency: 'sandbox_microcredits', units_per_point: 1000000 });
  });
  await t.test('characters meter effective UTF16 and sponsored calls retain platform cost', async () => {
    await billing.setPrice('chars', { mode: 'characters', input_price: 1000, output_price: 2000, max_charge: 100, revision: 0 }, 'admin');
    await billing.credit(owner('chars'), { operationId: 'credit', amount: 200, reason: 'sandbox' });
    await reserve('chars', 'r1', 'chars', '你😀'.length);
    assert.equal((await finish('chars', 'r1', 'success', '好😀'.length)).execution.charged, 9);
    await reserve('platform', 'r1', 'chars', 3, 'summary');
    const sponsored = await finish('platform', 'r1', 'success', 3);
    assert.equal(sponsored.execution.charged, 0);
    assert.equal(sponsored.execution.cost_microcredits, 9);
  });
  await t.test('tokens require real usage, unknown outcomes wait and 24h reconciliation releases once', async () => {
    await billing.setPrice('tokens', { mode: 'tokens', input_price: 1000, output_price: 2000, max_charge: 1000, revision: 0 }, 'admin');
    await billing.credit(owner('tokens'), { operationId: 'credit', amount: 2000, reason: 'sandbox' });
    await reserve('tokens', 'r1', 'tokens');
    assert.equal((await finish('tokens', 'r1', 'success', 3)).execution.status, 'pending_usage');
    assert.equal((await finish('tokens', 'r1', 'success', 3, { prompt_tokens: '10', completion_tokens: 20 })).execution.status, 'pending_usage');
    const actual = await finish('tokens', 'r1', 'success', 3, { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 });
    assert.equal(actual.execution.charged, 50);
    await reserve('tokens', 'failed', 'tokens');
    const failed = await finish('tokens','failed','failed',null,{prompt_tokens:12,completion_tokens:2});
    assert.equal(failed.execution.status,'released');
    assert.equal(failed.execution.charged,0);
    assert.deepEqual(failed.execution.usage,{prompt_tokens:12,completion_tokens:2});
    await reserve('tokens', 'r2', 'tokens');
    assert.equal((await finish('tokens', 'r2', 'unknown')).execution.status, 'pending_reconcile');
    assert.equal((await billing.reconcile()).released, 0);
    await db.query(`UPDATE ${schema}.executions SET reconcile_after=now()-interval '1 second' WHERE request_id='r2'`);
    assert.equal((await billing.reconcile()).released, 1);
    assert.equal((await billing.reconcile()).released, 0);
    const wallet = await billing.wallet(owner('tokens'));
    assert.equal(wallet.balance, 1950); assert.equal(wallet.held, 0);
    const entries = await billing.entries(owner('tokens'), { limit: 2 });
    assert.equal(entries.items.length, 2); assert.equal(entries.has_more, true);
  });
});
