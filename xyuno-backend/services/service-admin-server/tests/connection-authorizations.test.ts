import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { PgConnections } from '../src/data/service-connections.js';
import { ServiceConnections } from '../src/business/service-connections.js';
import { configuredConnections } from '../src/runtime/connection-control.js';
import { validateCatalog, validateProfile } from '../src/business/connection-profiles.js';
import { serviceApiRules, serviceApisOf } from '@xinyuzhou/service-rules/service-apis';
import type { Connection } from '../src/ports/service-connections.js';

async function setup(t: test.TestContext) {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('op','superadmin',0)");
  for (const file of ['006-service-connections.sql', '007-service-connection-assets.sql', '008-service-connection-agent-identity.sql', '009-service-connection-authorizations.sql'])
    await pool.query(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  const repository = new PgConnections(pool);
  return { pool, repository, service: new ServiceConnections(validateCatalog({ nodes: [], profiles: [] }), repository) };
}
type Read = { catalog: { id: string; direction: string; module: string; name: string; path: string }[];
  directions: Record<string, { configured: boolean; state: string; revision: number; allowed: string[]; updated_by: string | null; connected: boolean }> };

test('runtime authorization uses the configured environment and isolates default choices', async t => {
  const { pool, service: defaultService } = await setup(t);
  await defaultService.write('op', ['authorization', 'client-to-business'], { apis: ['c2b.case.events'], revision: 0 }, undefined);
  const service = configuredConnections(pool, { environment: 'qa50' });
  const read = () => service.read('op', ['authorization'], new URLSearchParams(), undefined) as Promise<Read & { environment: string }>;
  const before = await read();
  assert.equal(before.environment, 'qa50');
  assert.equal(before.directions['client-to-business']!.configured, false);
  await service.write('op', ['authorization', 'client-to-business'], { apis: ['c2b.ingest.entities'], revision: 0 }, undefined);
  assert.deepEqual((await read()).directions['client-to-business']!.allowed, ['c2b.ingest.entities']);
  const rows = await pool.query('SELECT environment,apis FROM platform.service_connection_authorizations ORDER BY environment');
  assert.deepEqual(rows.rows, [{ environment: 'default', apis: ['c2b.case.events'] }, { environment: 'qa50', apis: ['c2b.ingest.entities'] }]);
  assert.deepEqual((await defaultService.read('op', ['authorization'], new URLSearchParams(), undefined) as Read).directions['client-to-business']!.allowed, ['c2b.case.events']);
});

test('a direction never authorized lists every API as allowed and keeps the node defaults', async t => {
  const { service } = await setup(t);
  const read = await service.read('op', ['authorization'], new URLSearchParams(), undefined) as Read;
  assert.equal(read.catalog.length, serviceApisOf('client-to-business').length + serviceApisOf('business-to-client').length);
  for (const direction of ['business-to-client', 'client-to-business']) {
    const state = read.directions[direction]!;
    assert.deepEqual([state.configured, state.state, state.revision, state.connected], [false, 'default', 0, false]);
    assert.equal(state.allowed.length, serviceApisOf(direction as 'client-to-business').length);
  }
});

test('saving records the choice with revision CAS; invalid lists and stale revisions are refused', async t => {
  const { service } = await setup(t);
  const save = (direction: string, body: unknown) => service.write('op', ['authorization', direction], body, undefined) as Promise<Read['directions'][string]>;
  const saved = await save('client-to-business', { apis: ['c2b.case.events', 'c2b.ingest.entities'], revision: 0 });
  assert.deepEqual([saved.configured, saved.state, saved.revision, saved.updated_by], [true, 'pending', 1, 'op']);
  assert.deepEqual(saved.allowed, ['c2b.case.events', 'c2b.ingest.entities']);
  await assert.rejects(save('client-to-business', { apis: [], revision: 0 }), { code: 'REVISION_CONFLICT' });
  const cleared = await save('client-to-business', { apis: [], revision: 1 });
  assert.deepEqual([cleared.revision, cleared.allowed], [2, []]);
  // Two editors from the same revision: exactly one wins.
  const raced = await Promise.allSettled([save('client-to-business', { apis: ['c2b.case.events'], revision: 2 }), save('client-to-business', { apis: ['c2b.case.results'], revision: 2 })]);
  assert.deepEqual(raced.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  for (const body of [{ apis: ['b2c.accounts.list'], revision: 3 }, { apis: ['c2b.nope'], revision: 3 }, { apis: ['c2b.case.events', 'c2b.case.events'], revision: 3 },
    { apis: 'c2b.case.events', revision: 3 }, { apis: [], revision: -1 }, { apis: [] }, { apis: [], revision: 3, extra: 1 }])
    await assert.rejects(save("client-to-business", body), (error: unknown) => error instanceof Error, JSON.stringify(body));
  await assert.rejects(save('sideways', { apis: [], revision: 0 }));
  // The other direction is independent.
  assert.equal((await service.read('op', ['authorization'], new URLSearchParams(), undefined) as Read).directions['business-to-client']!.configured, false);
});

test('saved Business to Client choices acquire announcement APIs only after explicit selection', async t => {
  const { service } = await setup(t);
  const save = (apis: string[], revision: number) => service.write('op', ['authorization', 'business-to-client'], {apis, revision}, undefined) as Promise<Read['directions'][string]>;
  await save(['b2c.accounts.list'], 0);
  const read = await service.read('op', ['authorization'], new URLSearchParams(), undefined) as Read;
  const announcements = read.catalog.filter(api => api.id.startsWith('b2c.announcements.'));
  assert.equal(announcements.length, 7);
  assert.ok(announcements.every(api => api.direction === 'business-to-client' && api.module === '公告管理'));
  assert.deepEqual(read.directions['business-to-client']!.allowed, ['b2c.accounts.list']);
  const chosen = ['b2c.accounts.list', 'b2c.announcements.list', 'b2c.announcements.publish'];
  const saved = await save(chosen, 1);
  assert.deepEqual(saved.allowed, chosen.slice().sort());
  assert.deepEqual([saved.state, saved.revision], ['pending', 2]);
  await assert.rejects(save(chosen, 1), {code: 'REVISION_CONFLICT'});
});

test('the state is applied only when the converged revision carries exactly the saved choice', async t => {
  const { service, repository } = await setup(t);
  const ids = ['c2b.case.events', 'c2b.case.results'];
  await service.write('op', ['authorization', 'client-to-business'], { apis: ids, revision: 0 }, undefined);
  const connection = (apis: string[] | undefined) => ({
    id: '6f1d2c3e-0000-4000-8000-000000000001', name: 'n', description: '', environment: 'default', direction: 'client-to-business', control_version: 1, desired_revision: 1,
    last_converged_revision: 1, active_operation_id: null, next_revision: 2, epoch: 1, operations: [], audit: [],
    revisions: [{ revision: 1, profile_id: 'p', digest: 'd', source_revision: null, created_at: '', created_by: 'op', reason: '',
      profile: { ...(apis ? { api_authorization: { rules: serviceApiRules('client-to-business', apis) } } : {}) } }],
  }) as unknown as Connection;
  const state = async () => ((await service.read('op', ['authorization'], new URLSearchParams(), undefined)) as Read).directions['client-to-business']!;
  await repository.transaction(tx => tx.save(connection(undefined)));
  assert.deepEqual([(await state()).state, (await state()).connected], ['pending', true], 'nodes still run a revision without authorization');
  await repository.transaction(tx => tx.save(connection(['c2b.case.events'])));
  assert.equal((await state()).state, 'pending', 'an older choice is not the saved one');
  await repository.transaction(tx => tx.save(connection([...ids].reverse())));
  assert.equal((await state()).state, 'applied');
});

test('profiles accept only rules that equal the catalog entries of their own direction', () => {
  const base = (rules: unknown, direction = 'client-to-business') => ({
    environment: 'default', direction, profile_id: 'p1', label: 'l', endpoint_refs: ['e1'], timeout_profile_ref: 't1',
    bindings: [{ node_id: 'a1', role: 'caller', certificate_ref: 'c1', trust_ref: 't1', credential_ref: 'k1' }, { node_id: 'b1', role: 'receiver', certificate_ref: 'c2', trust_ref: 't1', credential_ref: 'k1' }],
    ...(rules === undefined ? {} : { api_authorization: { rules } }),
  });
  const rules = serviceApiRules('client-to-business', ['c2b.case.events']);
  assert.equal(validateProfile(base(rules)).api_authorization?.rules.filter(rule => rule.allowed).length, 1);
  assert.equal(validateProfile(base(undefined)).api_authorization, undefined);
  const first = rules[0]!;
  for (const bad of [[{ ...first, path: '/internal/v1/anything' }], [{ ...first, methods: ['GET'] }], [{ ...first, id: 'c2b.unknown' }], [first, first],
    [{ ...first, allowed: 'yes' }], [{ ...first, extra: 1 }], 'rules', serviceApiRules('business-to-client', ['b2c.accounts.list'])])
    assert.throws(() => validateProfile(base(bad)), (error: unknown) => error instanceof Error, JSON.stringify(bad).slice(0, 80));
});
