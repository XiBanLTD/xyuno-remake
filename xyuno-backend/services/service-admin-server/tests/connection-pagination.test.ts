import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {PgConnections} from '../src/data/service-connections.js';
import {ConnectionClients} from '../src/business/connection-clients.js';
import {ConnectionOnboarding} from '../src/business/connection-onboarding.js';
import {ServiceConnections} from '../src/business/service-connections.js';
import {validateCatalog} from '../src/business/connection-profiles.js';
import type {Connection} from '../src/ports/service-connections.js';
import type {ConnectionOnboardingAdapter} from '../src/ports/connection-onboarding.js';

// 固定 service-connections 与 clients 列表的 page、page_size 边界。两处共用同一套整数规则：
// 缺省 page=1、page_size=20；page 与 page_size 必须是正整数，page 没有上限；page_size 最多 100；
// 页码超过末页时返回空 items 且 total 不变。

type Page = {items: {id: string}[]; total: number; page: number; page_size: number};
const invalidInteger = {code: 'INVALID_CONFIG', status: 400, message: '版本或序号必须是正整数。'};

async function fixture(t: test.TestContext) {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('op','superadmin',0)");
  for (const file of ['006-service-connections.sql', '007-service-connection-assets.sql', '008-service-connection-agent-identity.sql', '009-service-connection-authorizations.sql'])
    await pool.query(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  return new PgConnections(pool);
}

// 每个用例只检查一个查询串；断言既覆盖状态码和错误码，也覆盖原样回显的 page、page_size。
async function boundaries(read: (query: string) => Promise<unknown>, ids: string[], maximumMessage: string) {
  const query = (value: string) => read(value) as Promise<Page>;
  const defaults = await query('');
  assert.deepEqual([defaults.page, defaults.page_size, defaults.total, defaults.items.length], [1, 20, 3, 3]);
  const second = await query('page=2&page_size=2');
  assert.deepEqual([second.page, second.page_size, second.total, second.items.length], [2, 2, 3, 1]);
  const firstPage = await query('page=1&page_size=2');
  assert.equal(new Set([...firstPage.items, ...second.items].map(row => row.id)).size, 3, '相邻两页不重复、不遗漏');
  assert.deepEqual([...firstPage.items, ...second.items].map(row => row.id).sort(), [...ids].sort());
  for (const outside of ['page=3&page_size=2', 'page=1000001', 'page=9007199254740991']) {
    const empty = await query(outside);
    assert.deepEqual(empty.items, [], outside);
    assert.equal(empty.total, 3, outside);
  }
  assert.equal((await query('page_size=100')).page_size, 100);
  await assert.rejects(read('page_size=101'), {code: 'INVALID_CONFIG', status: 400, message: maximumMessage});
  for (const bad of ['page=0', 'page=-1', 'page=1.5', 'page=abc', 'page=', 'page=1e21', 'page=9007199254740992',
    'page_size=0', 'page_size=-1', 'page_size=1.5', 'page_size=abc', 'page_size='])
    await assert.rejects(read(bad), invalidInteger, bad);
}

test('service-connections 列表与审计页的 page、page_size 边界', async t => {
  const repository = await fixture(t);
  const service = new ServiceConnections(validateCatalog({nodes: [], profiles: []}), repository);
  const ids: string[] = [];
  const connectionIds = [0, 1, 2].map(() => randomUUID());
  for (const [index, id] of connectionIds.entries()) {
    const connection: Connection = {
      id, name: '连接' + index, description: '', environment: 'test' + index, direction: 'business-to-client', control_version: 1,
      desired_revision: null, last_converged_revision: null, active_operation_id: null, next_revision: 1, epoch: 0, revisions: [], operations: [],
      audit: [0, 1, 2].map(n => ({actor: 'op', action: 'step-' + n, at: `2026-01-0${n + 1}T00:00:00.000Z`, reason: '边界测试', subject: id})),
    };
    await repository.transaction(tx => tx.save(connection));
    ids.push(id);
  }
  const list = (query: string) => service.read('op', [], new URLSearchParams(query), undefined);
  await boundaries(list, ids, '每页最多 100 条。');
  // 筛选后 total 只统计匹配行，越界页仍返回空列表。
  const one = await list('environment=test1') as Page, none = await list('environment=test1&page=2') as Page;
  assert.deepEqual([one.items.length, one.total], [1, 1]);
  assert.deepEqual([none.items.length, none.total, none.page], [0, 1, 2]);
  // 审计页使用同一套规则；同一连接的三条审计倒序返回。
  const audit = (query: string) => service.read('op', [connectionIds[0]!, 'audit'], new URLSearchParams(query), undefined) as Promise<{items: {action: string}[]; total: number; page: number; page_size: number}>;
  const first = await audit('page=1&page_size=2'), last = await audit('page=2&page_size=2');
  assert.deepEqual([...first.items, ...last.items].map(row => row.action), ['step-2', 'step-1', 'step-0']);
  assert.deepEqual([first.total, last.total, last.items.length], [3, 3, 1]);
  assert.deepEqual((await audit('page=3&page_size=2')).items, []);
  await assert.rejects(audit('page_size=101'), {code: 'INVALID_CONFIG', status: 400});
  await assert.rejects(audit('page=0'), invalidInteger);
});

test('clients 列表的 page、page_size 边界', async t => {
  const repository = await fixture(t);
  const adapter = (character: string): ConnectionOnboardingAdapter => ({
    capabilities: () => ({diagnostics: true, certificate_issuing: true, certificate_import: true, allow_loopback: false}), validateTarget: v => v,
    diagnose: async () => { throw Error('unexpected diagnostic'); },
    certificate: async () => ({certificate_pem: 'PUBLIC', chain_pem: 'CHAIN', ca_pem: 'CA', certificate_ref: 'certificate-' + character, trust_ref: 'trust-' + character,
      public_key_fingerprint: character.repeat(64), certificate: {issuer: 'test', serial: character, fingerprint256: character.repeat(64),
      not_before: '2026-01-01T00:00:00Z', not_after: '2028-01-01T00:00:00Z', revoked: false}}),
  });
  const service = new ServiceConnections(validateCatalog({nodes: [], profiles: []}), repository, {environment: 'remake50'});
  const clients = new ConnectionClients(repository, service, new ConnectionOnboarding(repository, adapter('a')), new ConnectionOnboarding(repository, adapter('b')), 'remake50', 'formal-ref');
  const ids: string[] = [];
  for (const address of ['192.0.2.10', '192.0.2.11', '192.0.2.12'])
    ids.push(((await clients.write('op', [], {address}, randomUUID())) as {id: string}).id);
  // 另一环境的 Client 不进入当前环境的列表。
  const foreign = new ConnectionClients(repository, service, new ConnectionOnboarding(repository, adapter('a')), new ConnectionOnboarding(repository, adapter('b')), 'qa50', 'qa-ref');
  await foreign.write('op', [], {address: '192.0.2.99'}, randomUUID());
  await boundaries(query => clients.read('op', [], new URLSearchParams(query), undefined), ids, '每页最多100条。');
  const filtered = await clients.read('op', [], new URLSearchParams('q=192.0.2.11&page=2'), undefined) as Page;
  assert.deepEqual([filtered.items.length, filtered.total, filtered.page], [0, 1, 2]);
});
