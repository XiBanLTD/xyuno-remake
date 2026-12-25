import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import net from 'node:net';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {createManagementApp} from '../src/api/app.js';
import {BootstrapService} from '../src/business/bootstrap.js';
import {ConnectionClients} from '../src/business/connection-clients.js';
import {ConnectionOnboarding} from '../src/business/connection-onboarding.js';
import {ServiceConnections} from '../src/business/service-connections.js';
import {validateCatalog} from '../src/business/connection-profiles.js';
import {PgConnections} from '../src/data/service-connections.js';
import {RootAndDigestCredentials, LegacyResponseCleaner} from '../src/infrastructure/credentials.js';
import type {Connection} from '../src/ports/service-connections.js';
import type {ConnectionOnboardingAdapter} from '../src/ports/connection-onboarding.js';
import type {Principal} from '../src/ports/bootstrap.js';

// 特征测试：GET /api/service-connections/clients 的列表响应在多环境、多 Client、多链路、多证书状态下逐字节固定。
// 覆盖排序（created_at 倒序）、分页与 total、q 与 status 筛选、各字段取值（含 null）、两个超级管理员视角下的部署包可下载差异，
// 以及非超级管理员、设备、未认证的拒绝。期望值在 fixtures/connection-clients-list.golden.json，由改动前实现生成
// （UPDATE_GOLDEN=1 重新生成，仅在响应契约确需改变时使用）。

const goldenPath = new URL('./fixtures/connection-clients-list.golden.json', import.meta.url);
const principals: Record<string, Principal | null> = {
  root: {id: 'root', name: '超级管理员', role: 'superadmin'},
  other: {id: 'other', name: '另一位超级管理员', role: 'superadmin'},
  dealer: {id: 'dealer', name: '代理商', role: 'dealer'},
  device: {id: 'device', name: '设备', role: 'device' as never},
};
// 资产与连接的主键是 uuid 列；用名字派生确定性的 uuid，保证黄金响应可重复。
const uid = (name: string) => { const h = createHash('sha256').update(name).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const day = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n * 60)).toISOString();
const validity = {valid: ['2020-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z'], expired: ['2020-01-01T00:00:00.000Z', '2021-01-01T00:00:00.000Z']} as const;
const adapter = (character: string): ConnectionOnboardingAdapter => ({
  capabilities: () => ({diagnostics: true, certificate_issuing: true, certificate_import: true, allow_loopback: false}), validateTarget: v => v,
  diagnose: async () => { throw Error('unexpected diagnostic'); },
  certificate: async () => { throw Error('unexpected certificate for ' + character); },
});

test('clients 列表响应逐字节固定，并保持 syncRegistry 的目录刷新', {timeout: 90000}, async t => {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('root','superadmin',0)");
  for (const file of ['006-service-connections.sql', '007-service-connection-assets.sql', '008-service-connection-agent-identity.sql', '009-service-connection-authorizations.sql'])
    await pool.query(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  const repository = new PgConnections(pool);

  // 每个环境、每个方向一条共享连接，其操作覆盖各种状态；Client 通过 links 指向这些操作。
  const operationStatuses = ['converged', 'passed', 'unknown', 'failed', 'partial', 'preparing', 'pending', 'verifying', 'activating'] as const;
  const shared: Record<string, Record<string, {connection: Connection; operations: Record<string, string>}>> = {};
  for (const environment of ['default', 'qa']) for (const direction of ['business-to-client', 'client-to-business'] as const) {
    const operations = Object.fromEntries(operationStatuses.map(status => [status, `op-${environment}-${direction}-${status}`]));
    const profile = {environment, direction, profile_id: 'p-' + direction, label: direction, endpoint_refs: [], timeout_profile_ref: 'standard-v1',
      bindings: [{node_id: 'node-c0', role: direction === 'business-to-client' ? 'receiver' : 'caller', certificate_ref: 'ref-c0', trust_ref: 'trust-c0', credential_ref: 'bootstrap-service-v1'}]};
    const connection = {id: uid(`conn-${environment}-${direction}`), name: `${environment}/${direction}`, description: '', environment, direction, control_version: 2, desired_revision: 1, last_converged_revision: 1,
      active_operation_id: null, next_revision: 2, epoch: 1,
      revisions: [{revision: 1, profile_id: profile.profile_id, profile, digest: 'd', source_revision: null, reason: 'seed', created_at: day(1), created_by: 'root'}],
      operations: operationStatuses.map((status, n) => ({operation_id: operations[status], kind: status === 'passed' ? 'test' : 'activation', revision: 1, epoch: 1, version: 1, status, nodes: [], created_by: 'root', authorized_by: 'root', created_at: day(n), test_expires_at: null})),
      audit: [{actor: 'root', action: 'seed', at: day(2), reason: '种子', subject: 'x'}]} as unknown as Connection;
    await repository.transaction(tx => tx.save(connection));
    (shared[environment] ??= {})[direction] = {connection, operations};
  }
  const certificate = async (id: string, purpose: 'data' | 'control', node: string, environment: string, kind: 'valid' | 'expired' | 'revoked') => repository.transaction(tx => tx.saveAsset({
    id, kind: 'certificate', environment, node_id: node, actor: 'root', created_at: day(0),
    state: {status: 'complete', purpose, result: {certificate_pem: 'PEM', chain_pem: 'CHAIN', ca_pem: 'CA', certificate_ref: 'ref-' + id, trust_ref: 'trust-' + id, public_key_fingerprint: id.padEnd(64, '0').slice(0, 64),
      certificate: {issuer: 'test', serial: id, fingerprint256: id.padEnd(64, '0').slice(0, 64), not_before: validity[kind === 'expired' ? 'expired' : 'valid'][0], not_after: validity[kind === 'expired' ? 'expired' : 'valid'][1], revoked: kind === 'revoked'}}},
  } as never));
  type Spec = {name: string; environment: string; actor: string; address: string; description: string; links?: [string, string]; stored: string; data?: 'valid' | 'expired' | 'revoked'; control?: 'valid' | 'expired' | 'revoked';
    delivery?: 'ready' | 'expired' | 'stale'; generating?: boolean; danglingLink?: boolean; extra?: Record<string, unknown>};
  const specs: Spec[] = [
    {name: 'c0', environment: 'default', actor: 'root', address: '192.0.2.10', description: 'Alpha 节点', links: ['converged', 'converged'], stored: 'draft', data: 'valid', control: 'valid', delivery: 'ready'},
    {name: 'c1', environment: 'default', actor: 'root', address: '192.0.2.11', description: 'Bravo 节点', links: ['passed', 'passed'], stored: 'draft', data: 'valid', control: 'valid', delivery: 'expired'},
    {name: 'c2', environment: 'default', actor: 'other', address: '192.0.2.12', description: '包含 ALPHA 大写', links: ['unknown', 'converged'], stored: 'draft', data: 'valid', control: 'expired'},
    {name: 'c3', environment: 'default', actor: 'root', address: '198.51.100.13', description: '', links: ['failed', 'passed'], stored: 'draft', data: 'revoked', control: 'valid', delivery: 'stale'},
    {name: 'c4', environment: 'default', actor: 'root', address: '198.51.100.14', description: 'Delta', links: ['preparing', 'converged'], stored: 'draft', data: 'valid', control: 'valid'},
    {name: 'c5', environment: 'default', actor: 'root', address: '203.0.113.15', description: 'Echo', links: ['pending', 'pending'], stored: 'draft'},
    {name: 'c6', environment: 'default', actor: 'root', address: '203.0.113.16', description: '无链路草稿', stored: 'draft'},
    {name: 'c7', environment: 'default', actor: 'other', address: '203.0.113.17', description: '无链路已诊断', stored: 'diagnosed', data: 'revoked', control: 'expired'},
    {name: 'c8', environment: 'default', actor: 'root', address: '203.0.113.18', description: '无链路已联机且生成中', stored: 'converged', data: 'valid', control: 'valid', generating: true},
    {name: 'c9', environment: 'default', actor: 'root', address: '203.0.113.19', description: 'Partial', links: ['partial', 'converged'], stored: 'draft', data: 'valid', control: 'valid'},
    {name: 'c10', environment: 'default', actor: 'root', address: '203.0.113.20', description: '链路指向不存在的操作', links: ['converged', 'converged'], danglingLink: true, stored: 'draft', data: 'valid', control: 'valid'},
    {name: 'c11', environment: 'default', actor: 'root', address: '203.0.113.21', description: '无链路已测试', stored: 'tested'},
    {name: 'c12', environment: 'default', actor: 'root', address: '203.0.113.22', description: 'Verifying', links: ['verifying', 'activating'], stored: 'draft', data: 'valid', control: 'valid'},
    {name: 'q1', environment: 'qa', actor: 'root', address: '192.0.2.200', description: 'QA 环境 Alpha', links: ['converged', 'converged'], stored: 'draft', data: 'valid', control: 'valid'},
    {name: 'q2', environment: 'qa', actor: 'root', address: '192.0.2.201', description: 'QA 环境', stored: 'draft'},
  ];
  for (const [index, spec] of specs.entries()) {
    const node = 'node-' + spec.name, dataId = spec.data ? uid('cd-' + spec.name) : undefined, controlId = spec.control ? uid('cc-' + spec.name) : undefined;
    if (dataId) await certificate(dataId, 'data', node, spec.environment, spec.data!);
    if (controlId) await certificate(controlId, 'control', node, spec.environment, spec.control!);
    const links = spec.links ? (['business-to-client', 'client-to-business'] as const).map((direction, n) => {
      const entry = shared[spec.environment]![direction]!;
      return {direction, connection_id: entry.connection.id, revision: 1, operation_id: spec.danglingLink ? 'op-missing' : entry.operations[spec.links![n]!], status: 'stale-stored-status'};
    }) : [];
    const delivery = spec.delivery ? {id: 'delivery-' + spec.name, actor: 'root', expires_at: spec.delivery === 'expired' ? '2020-01-01T00:00:00.000Z' : '2099-01-01T00:00:00.000Z',
      data_certificate_id: dataId, control_certificate_id: spec.delivery === 'stale' ? uid('other-control') : controlId, address: spec.address, servername: 'sn-' + spec.name} : undefined;
    await repository.transaction(tx => tx.saveAsset({id: uid('client-' + spec.name), kind: 'client', environment: spec.environment, node_id: node, actor: spec.actor, created_at: day(100 - index),
      state: {address: spec.address, description: spec.description, port: 18443, servername: 'sn-' + spec.name, candidate_port: 18444, connect_timeout_ms: 3000, request_timeout_ms: 10000, control_version: index + 1,
        updated_at: day(50 + index), diagnostics: [], certificates: [], ...(dataId ? {data_certificate_id: dataId} : {}), ...(controlId ? {control_certificate_id: controlId} : {}), links, status: spec.stored, runs: [],
        ...(delivery ? {certificate_delivery: delivery} : {}),
        ...(spec.generating ? {generating_delivery: {id: 'gen-' + spec.name, actor: 'root', key: 'key-' + spec.name, data_certificate_id: 'g1', control_certificate_id: 'g2', address: spec.address, servername: 'sn-' + spec.name}} : {})}} as never));
  }

  const service = new ServiceConnections(validateCatalog({nodes: [], profiles: []}), repository);
  const deliveries = {inspect: async () => ({}), prepare: async () => { throw Error('unused'); }, archive: async () => Buffer.alloc(0)} as never;
  const clients = new ConnectionClients(repository, service, new ConnectionOnboarding(repository, adapter('a')), new ConnectionOnboarding(repository, adapter('b')), 'default', 'bootstrap-service-v1',
    {control: {address: '192.0.2.1', port: 18446, servername: 'control.test', fingerprint: 'c'.repeat(64)}}, deliveries);
  service.clientFacade = clients;
  const bootstrap = new BootstrapService(
    {findActiveManagementPrincipal: async () => undefined, listDealerApplications: async () => []},
    new RootAndDigestCredentials('service-root'),
    {settings: {}, voices: [], clientUrl: '', configuredSnCount: 0, promptVariable: ''}, undefined,
    async header => principals[header.slice('Bearer ams-'.length)] ?? (() => { throw Error('unexpected session ' + header); })() as never);
  const server = http.createServer(createManagementApp(bootstrap, new LegacyResponseCleaner([]), {serviceConnections: service}));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + (server.address() as net.AddressInfo).port + '/api/service-connections/clients';

  const queries = ['', 'page_size=3', 'page=2&page_size=3', 'page=3&page_size=3', 'page=5&page_size=3', 'page=6&page_size=3', 'page=4&page_size=4', 'page=99', 'page_size=100', 'page_size=1&page=13',
    'q=alpha', 'q=ALPHA', 'q=192.0.2.1', 'q=198.51&page_size=1&page=2', 'q=不存在', 'q=%20',
    'status=converged', 'status=tested', 'status=unknown', 'status=failed', 'status=activating', 'status=testing', 'status=draft', 'status=diagnosed', 'status=nothing',
    'status=converged&page_size=1', 'status=converged&page_size=1&page=2', 'status=unknown&q=alpha', 'status=&q=bravo', 'status=activating&page=2&page_size=1',
    'page=0', 'page_size=0', 'page_size=101', 'page=1.5', 'page_size=abc', 'status=converged&page=0'];
  const recorded: Record<string, {status: number; body: string}> = {};
  for (const who of ['root', 'other']) for (const query of queries) {
    const response = await fetch(base + (query ? '?' + query : ''), {headers: {authorization: 'Bearer ams-' + who}});
    recorded[`${who} ?${query}`] = {status: response.status, body: await response.text()};
  }
  for (const who of ['dealer', 'device', 'none']) {
    const response = await fetch(base, {headers: who === 'none' ? {} : {authorization: 'Bearer ams-' + who}});
    recorded[`${who} (denied)`] = {status: response.status, body: await response.text()};
  }
  const detail = await fetch(base + '/' + uid('client-c0'), {headers: {authorization: 'Bearer ams-root'}});
  recorded['root /client-c0'] = {status: detail.status, body: await detail.text()};

  // 结构性断言：即使黄金文件被误更新，这些事实也必须成立。
  const read = (key: string) => JSON.parse(recorded[key]!.body) as {items: any[]; total: number; page: number; page_size: number};
  const all = read('root ?page_size=100');
  assert.deepEqual(all.items.map(i => i.id), specs.filter(s => s.environment === 'default').map(s => uid('client-' + s.name)), '按 created_at 倒序，仅当前环境');
  assert.equal(all.total, 13);
  assert.deepEqual(Object.fromEntries(all.items.map(i => [i.id, i.status])), {
    [uid('client-c0')]: 'converged', [uid('client-c1')]: 'tested', [uid('client-c2')]: 'unknown', [uid('client-c3')]: 'failed', [uid('client-c4')]: 'activating', [uid('client-c5')]: 'testing', [uid('client-c6')]: 'draft', [uid('client-c7')]: 'diagnosed',
    [uid('client-c8')]: 'converged', [uid('client-c9')]: 'unknown', [uid('client-c10')]: 'converged', [uid('client-c11')]: 'tested', [uid('client-c12')]: 'activating'}, '有链路的 Client 状态由链路重新计算，无链路的沿用存储值');
  assert.deepEqual(read('root ?status=converged').items.map(i => i.id), [uid('client-c0'), uid('client-c8'), uid('client-c10')]);
  assert.deepEqual([read('root ?status=converged').total, read('root ?status=nothing').total, read('root ?status=nothing').items.length], [3, 0, 0]);
  assert.deepEqual(read('root ?q=alpha').items.map(i => i.id), [uid('client-c0'), uid('client-c2')], 'q 不区分大小写，匹配地址与描述');
  assert.deepEqual(read('root ?status=&q=bravo').items.map(i => i.id), [uid('client-c1')], '空 status 不筛选');
  assert.deepEqual([read('root ?page=3&page_size=3').items.length, read('root ?page=5&page_size=3').items.length, read('root ?page=6&page_size=3').items.length, read('root ?page=6&page_size=3').total], [3, 1, 0, 13]);
  assert.equal(all.items[0].certificate_delivery.download_available, true);
  assert.equal(read('other ?page_size=100').items[0].certificate_delivery.download_available, false, '部署包只对生成它的管理员可下载');
  assert.equal(all.items.find(i => i.id === uid('client-c6')).certificate_delivery, undefined);
  assert.equal(recorded['root ?page=0']!.status, 400); assert.equal(recorded['root ?page_size=101']!.status, 400);
  for (const key of ['dealer (denied)', 'device (denied)']) assert.equal(recorded[key]!.status, 403, key);
  assert.equal(recorded['none (denied)']!.status, 401);

  // syncRegistry 的目录刷新必须保留：列表之后目录里有来自 Client 控制证书的节点，即使被请求页本身没有链路。
  for (const query of ['', 'page=2&page_size=3', 'status=draft', 'q=%E6%97%A0%E9%93%BE%E8%B7%AF']) {
    service.catalog.nodes = []; service.catalog.assets = {endpoints: [], timeouts: [], bindings: []} as never;
    const response = await fetch(base + (query ? '?' + query : ''), {headers: {authorization: 'Bearer ams-root'}});
    assert.equal(response.status, 200); await response.text();
    // 有完成的控制证书的 Client 进入节点目录（含 qa 环境）；有完成的数据证书且凭据映射可证明的 Client 每个方向各一条绑定（qa 环境无可证明的凭据，跳过）。
    assert.deepEqual(service.catalog.nodes.map(n => n.node_id).sort(), ['c0', 'c1', 'c2', 'c3', 'c4', 'c7', 'c8', 'c9', 'c10', 'c12', 'q1'].map(n => 'node-' + n).sort(), '目录刷新: ' + query);
    assert.equal((service.catalog.assets as {bindings: unknown[]}).bindings.length, 20, '目录绑定: ' + query);
  }

  if (process.env.UPDATE_GOLDEN === '1') { mkdirSync(new URL('./fixtures/', import.meta.url), {recursive: true}); writeFileSync(goldenPath, JSON.stringify(recorded, null, 1) + '\n'); }
  assert.deepEqual(recorded, JSON.parse(readFileSync(goldenPath, 'utf8')), '与改动前实现生成的黄金响应逐字节一致');
});
