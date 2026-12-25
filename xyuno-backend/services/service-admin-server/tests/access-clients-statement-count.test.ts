import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {readApplicationAccess} from '../src/business/application-access-read.js';
import {ConnectionClients} from '../src/business/connection-clients.js';
import {ConnectionOnboarding} from '../src/business/connection-onboarding.js';
import {ServiceConnections} from '../src/business/service-connections.js';
import {validateCatalog} from '../src/business/connection-profiles.js';
import {PgApplicationSkRepository} from '../src/data/application-sk-repository.js';
import {PgConnections} from '../src/data/service-connections.js';
import type {Connection} from '../src/ports/service-connections.js';
import type {ConnectionOnboardingAdapter} from '../src/ports/connection-onboarding.js';

// PG8：语句数不随行数增长。响应内容由 *-characterization.test.ts 固定，这里固定「取数方式」：
// /api/access 每种补查一条批量语句；clients 列表只补查当前页，且一次请求只同步一次注册表、每个连接只读一次。

/** Counts every statement that runs on clients of this pool. */
function counted(config: pg.PoolConfig) {
  const pool = new pg.Pool(config), statements: string[] = [];
  const connect = pool.connect.bind(pool) as unknown as () => Promise<pg.PoolClient & {wrapped?: boolean}>;
  (pool as unknown as {connect: unknown}).connect = async () => {
    const client = await connect();
    if (!client.wrapped) {
      const original = client.query.bind(client) as (q: unknown, v?: unknown) => Promise<unknown>;
      (client as unknown as {query: unknown}).query = (q: any, v?: any) => { statements.push(typeof q === 'string' ? q : q.text); return original(q, v); };
      client.wrapped = true;
    }
    return client;
  };
  return {pool, statements};
}
const uid = (name: string) => { const h = createHash('sha256').update(name).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };

test('/api/access 的语句数与应用、设备、账号的数量无关', {timeout: 60000}, async t => {
  const postgres = temporaryPostgres(), seedPool = new pg.Pool(postgres.config), measured = counted(postgres.config);
  t.after(async () => { await seedPool.end(); await measured.pool.end(); postgres.close(); });
  await seedPool.query(`CREATE SCHEMA platform;
CREATE TABLE platform.accounts(id text PRIMARY KEY,name text,role text,parent_id text,disabled bigint DEFAULT 0);
CREATE TABLE platform.dealer_plans(dealer_id text PRIMARY KEY,expires_at bigint,max_apps bigint DEFAULT 10,max_devices bigint DEFAULT 0,concurrency bigint DEFAULT 10,request_quota bigint DEFAULT 0,concurrency_max bigint DEFAULT 10,concurrency_editable bigint DEFAULT 0);
CREATE TABLE platform.access_keys(id text PRIMARY KEY,account_id text,digest text,expires_at bigint,revoked bigint DEFAULT 0);
CREATE TABLE platform.managed_apps(id text PRIMARY KEY,dealer_id text,name text,config text DEFAULT '{}',version bigint DEFAULT 1,disabled bigint DEFAULT 0,deleted_at bigint DEFAULT 0);
CREATE TABLE platform.devices(id text PRIMARY KEY,dealer_id text,app_id text,name text,overrides text DEFAULT '{}',disabled bigint DEFAULT 0,expires_at bigint DEFAULT 0,request_quota bigint DEFAULT 0,concurrency bigint DEFAULT 1,assignment_version bigint DEFAULT 1,legacy bigint DEFAULT 0);
CREATE TABLE platform.device_keys(id text PRIMARY KEY,device_id text,digest text,expires_at bigint,revoked bigint DEFAULT 0);
CREATE TABLE platform.device_deletions(device_id text PRIMARY KEY,deleted_at bigint);
CREATE TABLE platform.application_routes(app_id text,sn text,code text,synced_version bigint DEFAULT 0,PRIMARY KEY(app_id,sn));
CREATE TABLE platform.application_voice_routes(app_id text,voice_code text,sn text,code text,synced_version bigint DEFAULT 0,PRIMARY KEY(app_id,voice_code,sn));
INSERT INTO platform.accounts(id,name,role) VALUES('root','root','superadmin');`);
  const repository = new PgApplicationSkRepository(measured.pool as pg.Pool), root = {id: 'root', name: 'root', role: 'superadmin'} as const;
  const grow = async (apps: number, from: number) => {
    await seedPool.query(`INSERT INTO platform.accounts(id,name,role,parent_id) SELECT 'd'||g,'d'||g,'dealer','root' FROM generate_series(${from},${from + apps - 1}) g;
      INSERT INTO platform.dealer_plans(dealer_id,expires_at) SELECT 'd'||g,0 FROM generate_series(${from},${from + apps - 1}) g;
      INSERT INTO platform.access_keys(id,account_id,digest,expires_at) SELECT 'ak'||g||'_'||k,'d'||g,'ad'||g||'_'||k,0 FROM generate_series(${from},${from + apps - 1}) g,generate_series(1,2) k;
      INSERT INTO platform.managed_apps(id,dealer_id,name) SELECT 'pa'||g,'d'||g,'app'||g FROM generate_series(${from},${from + apps - 1}) g;
      INSERT INTO platform.application_routes(app_id,sn,code) SELECT 'pa'||g,'sn'||g,'c'||g FROM generate_series(${from},${from + apps - 1}) g;
      INSERT INTO platform.application_voice_routes(app_id,voice_code,sn,code) SELECT 'pa'||g,'v','vs'||g,'vc'||g FROM generate_series(${from},${from + apps - 1}) g;
      INSERT INTO platform.devices(id,dealer_id,app_id,name) SELECT 'dev'||g||'_'||k,'d'||g,'pa'||g,'dev' FROM generate_series(${from},${from + apps - 1}) g,generate_series(1,3) k;
      INSERT INTO platform.device_keys(id,device_id,digest,expires_at) SELECT 'dk'||g||'_'||k,'dev'||g||'_'||k,'dd'||g||'_'||k,0 FROM generate_series(${from},${from + apps - 1}) g,generate_series(1,3) k;`);
  };
  const run = async () => { measured.statements.length = 0; const view = await readApplicationAccess(repository, root); return {count: measured.statements.length, view}; };
  await grow(3, 1); const small = await run();
  await grow(60, 4); const large = await run();
  assert.equal(small.view.applications.length, 3); assert.equal(large.view.applications.length, 63);
  assert.equal(large.view.devices.length, 189); assert.equal(large.view.accounts.length, 64);
  // BEGIN + 3 条列表 + 路由、音色路由、设备数 + 设备密钥 + 套餐 + 账号密钥 + COMMIT。
  assert.equal(small.count, 11, '3 个应用时的语句数');
  assert.equal(large.count, small.count, '63 个应用、189 台设备、64 个账号时语句数不变');
});

test('clients 列表：语句数只与页大小有关，同一请求只同步一次注册表且每个连接只读一次', {timeout: 90000}, async t => {
  const postgres = temporaryPostgres(), seedPool = new pg.Pool(postgres.config), measured = counted(postgres.config);
  t.after(async () => { await seedPool.end(); await measured.pool.end(); postgres.close(); });
  await seedPool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('op','superadmin',0)");
  for (const file of ['006-service-connections.sql', '007-service-connection-assets.sql', '008-service-connection-agent-identity.sql', '009-service-connection-authorizations.sql'])
    await seedPool.query(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  const seed = new PgConnections(seedPool), repository = new PgConnections(measured.pool as pg.Pool);
  const stamp = '2026-01-01T00:00:00.000Z';
  const connectionIds = ['business-to-client', 'client-to-business'].map(direction => uid('connection-' + direction));
  for (const [n, direction] of (['business-to-client', 'client-to-business'] as const).entries()) {
    const profile = {environment: 'default', direction, profile_id: 'p-' + direction, label: direction, endpoint_refs: [], timeout_profile_ref: 'standard-v1', bindings: []};
    await seed.transaction(tx => tx.save({id: connectionIds[n]!, name: direction, description: '', environment: 'default', direction, control_version: 1, desired_revision: 1, last_converged_revision: 1, active_operation_id: null,
      next_revision: 2, epoch: 0, revisions: [{revision: 1, profile_id: profile.profile_id, profile, digest: 'd', source_revision: null, reason: 'seed', created_at: stamp, created_by: 'op'}],
      operations: [{operation_id: 'op-' + direction, kind: 'activation', revision: 1, epoch: 0, version: 1, status: n ? 'passed' : 'converged', nodes: [], created_by: 'op', authorized_by: 'op', created_at: stamp, test_expires_at: null}],
      audit: []} as unknown as Connection));
  }
  let seeded = 0;
  const addClients = async (count: number) => {
    for (let i = 0; i < count; i++, seeded++) await seed.transaction(tx => tx.saveAsset({id: uid('client-' + seeded), kind: 'client', environment: 'default', node_id: 'node' + seeded, actor: 'op',
      created_at: new Date(Date.UTC(2026, 0, 1) - seeded * 1000).toISOString(),
      state: {address: '192.0.2.' + (seeded % 250), description: '节点' + seeded, port: 18443, servername: 'n' + seeded, candidate_port: 18444, connect_timeout_ms: 3000, request_timeout_ms: 10000, control_version: 1, updated_at: stamp,
        diagnostics: [], certificates: [], links: (['business-to-client', 'client-to-business'] as const).map((direction, n) => ({direction, connection_id: connectionIds[n], revision: 1, operation_id: 'op-' + direction, status: 'x'})),
        status: 'draft', runs: []}} as never));
  };
  const adapter = (): ConnectionOnboardingAdapter => ({capabilities: () => ({diagnostics: true, certificate_issuing: false, certificate_import: true, allow_loopback: false}), validateTarget: v => v,
    diagnose: async () => { throw Error('unused'); }, certificate: async () => { throw Error('unused'); }});
  const service = new ServiceConnections(validateCatalog({nodes: [], profiles: []}), repository);
  const clients = new ConnectionClients(repository, service, new ConnectionOnboarding(repository, adapter()), new ConnectionOnboarding(repository, adapter()), 'default', 'bootstrap-service-v1');
  service.clientFacade = clients;
  let syncs = 0; const sync = service.syncRegistry.bind(service); service.syncRegistry = async () => { syncs++; return sync(); };
  const list = async (query: string) => {
    measured.statements.length = 0; syncs = 0;
    const result = await clients.read('op', [], new URLSearchParams(query), undefined) as {items: {id: string}[]; total: number};
    return {statements: measured.statements.length, syncs, result, lockedTransactions: measured.statements.filter(s => /pg_advisory_xact_lock/.test(s)).length};
  };
  await addClients(10); const small = {page: await list('page_size=5'), status: await list('status=testing&page_size=5')};
  await addClients(90); const large = {page: await list('page_size=5'), status: await list('status=testing&page_size=5')};
  assert.deepEqual([small.page.result.total, large.page.result.total], [10, 100]);
  assert.deepEqual([small.page.result.items.length, large.page.result.items.length], [5, 5]);
  assert.equal(large.page.statements, small.page.statements, '100 个 Client 与 10 个 Client 的语句数相同（页大小都是 5）');
  assert.equal(large.status.statements, small.status.statements, '带 status 筛选时语句数也不随 Client 数增长');
  assert.deepEqual([small.page.syncs, large.page.syncs, small.status.syncs, large.status.syncs], [1, 1, 1, 1], '每次列表请求只同步一次注册表');
  // 两个方向的操作分别是 converged 与 passed，重算后的状态是 testing；筛选后的 total 与分页同样正确。
  assert.deepEqual([small.status.result.total, large.status.result.total, large.status.result.items.length], [10, 100, 5]);
});
