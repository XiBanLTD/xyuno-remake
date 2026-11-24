import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { PgConnections } from '../src/data/service-connections.js';
import { ServiceConnections } from '../src/business/service-connections.js';
import { validateCatalog } from '../src/business/connection-profiles.js';
import type { Command } from '../src/ports/service-connections.js';

test('PostgreSQL publication freezes a tested baseline, confirms both roles, reconciles uncertain activation and replays the original request', async (t) => {
  const postgres = temporaryPostgres(),
    pool = new pg.Pool(postgres.config);
  t.after(async () => {
    await pool.end();
    postgres.close();
  });
  await pool.query(
    "CREATE SCHEMA platform; CREATE TABLE platform.accounts(id text,role text,disabled integer); INSERT INTO platform.accounts VALUES ('op','superadmin',0)"
  );
  await pool.query(
    readFileSync(new URL('../migrations/006-service-connections.sql', import.meta.url), 'utf8')
  );
  const nodes = ['business', 'client'];
  const profiles = ['v1', 'v2'].map((profile_id) => ({
    environment: 'test',
    direction: 'business-to-client',
    profile_id,
    label: profile_id,
    endpoint_refs: ['peer-v1'],
    timeout_profile_ref: 'timeouts-v1',
    bindings: nodes.map((node_id, i) => ({
      node_id,
      role: i ? 'receiver' : 'caller',
      certificate_ref: 'cert-' + profile_id,
      trust_ref: 'ca-v1',
      credential_ref: 'service-v1'
    }))
  }));
  const catalog = validateCatalog({
    nodes: nodes.map((node_id, i) => ({
      node_id,
      environment: 'test',
      fingerprint256: (i ? 'bb' : 'aa').repeat(32)
    })),
    profiles
  });
  const service = new ServiceConnections(catalog, new PgConnections(pool));
  const write = async (path: string[], body: unknown, key = randomUUID()) =>
    (await service.write('op', path, body, key)) as {
      id: string;
      operation_id: string;
      control_version: number;
      version: number;
    };
  const view = async (path: string[]) =>
    (await service.read('op', path, new URLSearchParams(), undefined)) as {
      status: string;
      version: number;
      control_version: number;
      last_converged_revision: number;
    };
  const effective = new Map<string, { revision: number; digest: string }>();
  let sequence = 0;
  const ack = async (cmd: Command, outcome = 'ok') => {
    const current = effective.get(cmd.node_id);
    return service.report(cmd.node_id, {
      command_id: cmd.command_id,
      outcome,
      observed_revision: current?.revision ?? null,
      observed_digest: current?.digest ?? null,
      generation: 'test-process',
      sequence: ++sequence
    });
  };
  const pull = async (node: string, action: string) => {
    const { commands } = await service.commands(node);
    assert.equal(commands.length, 1);
    assert.equal(commands[0].action, action);
    return commands[0];
  };
  const body = {
    environment: 'test',
    direction: 'business-to-client',
    name: '业务通信',
    description: '',
    profile_id: 'v1',
    reason: '初始化'
  };
  const key = randomUUID(),
    created = await write([], body, key),
    id = created.id;
  assert.deepEqual(await write([], body, key), created);
  await assert.rejects(write([], { ...body, name: '别名' }, key), { code: 'IDEMPOTENCY_CONFLICT' });
  await assert.rejects(write([], body), { code: 'REVISION_CONFLICT' });
  assert.deepEqual(
    await service.read(
      'op',
      ['requests', 'lookup'],
      new URLSearchParams({ environment: 'test', kind: 'create' }),
      key
    ),
    created
  );
  await assert.rejects(write([id, 'tests'], { revision: 1 }), { code: 'EXECUTOR_UNAVAILABLE' });
  for (const node of nodes) await service.commands(node);
  async function candidate(revision: number) {
    const test = await write([id, 'tests'], { revision });
    assert.deepEqual((await service.commands('business')).commands, []);
    for (const n of ['client', 'business'])
      assert.deepEqual(await ack(await pull(n, 'check')), { accepted: true });
    assert.equal((await view([id, 'tests', test.operation_id])).status, 'passed');
    return test.operation_id;
  }
  async function start(revision: number, test_id: string) {
    return await write([id, 'activations'], {
      revision,
      test_id,
      control_version: (await view([id])).control_version,
      reason: '切换'
    });
  }
  const test1 = await candidate(1),
    act = await start(1, test1);
  for (const n of nodes) await ack(await pull(n, 'prepare'));
  assert.deepEqual((await service.commands('business')).commands, []);
  const receiver = await pull('client', 'activate');
  effective.set('client', { revision: 1, digest: receiver.digest });
  await ack(receiver, 'unknown');
  assert.equal((await view([id, 'operations', act.operation_id])).status, 'unknown');
  await assert.rejects(
    write([id, 'operations', act.operation_id, 'resume'], {
      operation_version: (await view([id, 'operations', act.operation_id])).version,
      reason: '继续'
    }),
    { code: 'OPERATION_UNKNOWN' }
  );
  await write([id, 'operations', act.operation_id, 'reconcile'], {});
  for (const n of nodes) await ack(await pull(n, 'reconcile'));
  const partial = await view([id, 'operations', act.operation_id]);
  assert.equal(partial.status, 'partial');
  await write([id, 'operations', act.operation_id, 'resume'], {
    operation_version: partial.version,
    reason: '继续'
  });
  await ack(await pull('business', 'prepare'));
  const caller = await pull('business', 'activate');
  effective.set('business', { revision: 1, digest: caller.digest });
  await ack(caller);
  for (const n of nodes) {
    const check = await pull(n, 'check');
    assert.equal(check.mode, 'live');
    await ack(check);
  }
  assert.equal((await view([id])).last_converged_revision, 1);
  const current = await view([id]);
  const draftInput = {
    base_revision: 1,
    control_version: current.control_version,
    reason: '新组合',
    profile_id: 'v2'
  };
  const drafts = await Promise.allSettled([
    write([id, 'revisions'], draftInput),
    write([id, 'revisions'], draftInput)
  ]);
  assert.equal(drafts.filter((d) => d.status === 'fulfilled').length, 1);
  const test2 = await candidate(2);
  const failed = await start(2, test2);
  await ack(await pull('business', 'prepare'));
  await ack(await pull('client', 'prepare'), 'failed');
  assert.equal((await view([id])).status, 'discarding');
  for (const n of nodes) await ack(await pull(n, 'discard-prepared'));
  assert.equal((await view([id, 'operations', failed.operation_id])).status, 'failed');
  assert.equal((await view([id])).last_converged_revision, 1);
  assert.deepEqual(
    (await service.commands('client')).admissions.map((a) => a.revision),
    [1]
  );
  async function finish(rev: number) {
    for (const n of nodes) await ack(await pull(n, 'prepare'));
    for (const n of ['client', 'business']) {
      const command = await pull(n, 'activate');
      effective.set(n, { revision: rev, digest: command.digest });
      await ack(command);
    }
    for (const n of nodes) await ack(await pull(n, 'check'));
    assert.equal((await view([id])).last_converged_revision, rev);
  }
  await start(2, await candidate(2));
  await finish(2);
  await write([id, 'revisions'], {
    base_revision: 2,
    copy_from_revision: 1,
    control_version: (await view([id])).control_version,
    reason: '恢复已验证历史'
  });
  const restoreTest = await candidate(3);
  const restoration = {
    revision: 3,
    source_revision: 1,
    test_id: restoreTest,
    control_version: (await view([id])).control_version,
    reason: '恢复'
  };
  await assert.rejects(write([id, 'restorations'], { ...restoration, source_revision: 2 }), {
    code: 'UNSAFE_RESTORE'
  });
  await write([id, 'restorations'], restoration);
  await finish(3);
  await start(2, await candidate(2));
  await pool.query("UPDATE platform.accounts SET disabled=1 WHERE id='op'");
  assert.deepEqual((await service.commands('client')).commands, []);
  assert.equal((await view([id])).status, 'unknown');
});
