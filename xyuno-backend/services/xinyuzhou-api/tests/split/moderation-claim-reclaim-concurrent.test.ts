import assert from 'node:assert/strict';
import test from 'node:test';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {Database} from '../../src/data/database.js';
import {PgModerationStore} from '../../src/data/security-audit/moderation.js';
import {ModerationService, type ModerationInput} from '../../src/business/moderation/service.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';

const rounds = 20;

// Two requests that retry the same stuck detection record at the same time, each through its own service and its own
// connection pool (so the claims run on different connections). The detector is slow, so the claimer is still inside
// the detector call when the other request evaluates its claim.
test('two simultaneous reclaims of a stuck record reach the detector once and keep the first audit record', {timeout: 120000}, async t => {
  const postgres = temporaryPostgres();
  const dbs = [new Database(postgres.config, 'public'), new Database(postgres.config, 'public')];
  t.after(async () => { try { await Promise.all(dbs.map(db => db.close())); } finally { postgres.close(); } });
  t.mock.method(console, 'warn', () => undefined); // guardrail.request_reclaimed log lines
  await migrateCaseSchema(dbs[0]);

  let calls = 0, reclaimed = 0, mode: 'first' | 'retry' = 'first';
  // Opened by the request that lost the claim, or after 3 seconds so a broken claim fails the assertions instead of hanging.
  let release: () => void = () => undefined;
  let gate = Promise.resolve();
  const detector = {
    async check() {
      calls++;
      if (mode === 'retry') await gate;
      return {suggestion: 'pass' as const, request_id: mode, labels: [], risk_level: 'R0'};
    },
  };
  const services = dbs.map(db => new ModerationService([{ref: 'p', mode: 'enforce'}], detector, new PgModerationStore(db), undefined, () => { reclaimed++; }));
  const count = async (sql: string, ...params: unknown[]) => (await dbs[0].query<{n: number}>(sql, params)).rows[0].n;

  for (let round = 0; round < rounds; round++) {
    const input: ModerationInput = {
      operation_id: 'op-concurrent-' + round, request_id: 'req-concurrent-' + round, tenant_id: 'tenant', account_id: 'account',
      model_id: 'model', model_version: '1', policy_ref: 'p', direction: 'output', text: 'synthetic ' + round,
    };
    // The first attempt completes and writes its audit record; the record is then made stuck again, 31 seconds old.
    mode = 'first'; calls = 0; reclaimed = 0;
    assert.equal((await services[0].check(input)).status, 'completed');
    assert.equal(calls, 1);
    const [before] = (await dbs[0].query<{id: string; detection_request_id: string; request_time: Date; raw: unknown}>(
      'SELECT id,detection_request_id,request_time,raw FROM business_archive.security_audit_records WHERE data_id=$1', [input.operation_id])).rows;
    assert.equal(before.detection_request_id, 'first');
    await dbs[0].query(`UPDATE business_archive.moderation_requests SET completed_at=NULL,created_at=now()-interval '31 seconds'
      WHERE id=substr($1,11)`, [before.id]);

    mode = 'retry'; calls = 0;
    const timer = {id: undefined as NodeJS.Timeout | undefined};
    gate = new Promise<void>(resolve => { release = resolve; timer.id = setTimeout(resolve, 3000); });
    const results = await Promise.all(services.map(service => service.check(input).then(result => {
      // The request that lost the claim answers "pending" while the claimer is still in the detector; that lets it go.
      if (result.status === 'pending') release();
      return result;
    })));

    clearTimeout(timer.id);

    // Exactly one request reached the detector. It answers "completed"; the other sees the refreshed, unfinished record
    // and answers "pending" without allowing the content.
    assert.equal(calls, 1, 'round ' + round);
    assert.equal(reclaimed, 1, 'round ' + round);
    assert.deepEqual(results.map(r => r.status).sort(), ['completed', 'pending'], 'round ' + round);
    assert.equal(results.find(r => r.status === 'pending')!.allowed, false);
    assert.equal(results.find(r => r.status === 'completed')!.allowed, true);

    // The audit record of the first attempt is neither duplicated nor overwritten (ON CONFLICT DO NOTHING).
    const after = (await dbs[0].query<{id: string; detection_request_id: string; request_time: Date; raw: unknown}>(
      'SELECT id,detection_request_id,request_time,raw FROM business_archive.security_audit_records WHERE data_id=$1', [input.operation_id])).rows;
    assert.equal(after.length, 1, 'round ' + round);
    assert.deepEqual(after[0], before, 'round ' + round);
    assert.equal(await count('SELECT count(*)::int n FROM business_archive.moderation_requests WHERE id=$1', before.id.slice('guardrail:'.length)), 1);
    assert.equal(await count('SELECT count(*)::int n FROM business_archive.moderation_requests WHERE id=$1 AND completed_at IS NOT NULL', before.id.slice('guardrail:'.length)), 1);

    // The record is finished now, so a further retry does not reach the detector.
    calls = 0;
    assert.equal((await services[1].check(input)).status, 'completed');
    assert.equal(calls, 0);
  }
});
