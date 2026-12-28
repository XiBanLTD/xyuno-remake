import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {PgConnections} from '../src/data/service-connections.js';
import {ConnectionOnboarding} from '../src/business/connection-onboarding.js';
import {ServiceConnections} from '../src/business/service-connections.js';
import {validateCatalog} from '../src/business/connection-profiles.js';
import type {ConnectionOnboardingAdapter} from '../src/ports/connection-onboarding.js';
// PG13：GET /service-connections/certificates 与 /diagnostics 默认只返回最近 100 条，limit / cursor 向更早翻页。
// 列表跨环境、按 created_at DESC, id DESC；游标是上一页最后一条的 id，且必须是同一类资产。
type Page = {items: {id: string; kind: string; created_at: string}[]; has_more: boolean; next_cursor: string | null};
test('证书与诊断列表分页：默认上限、翻页不重不漏、同时间戳按 id、非法参数', {timeout: 60000}, async t => {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query("CREATE SCHEMA platform;CREATE TABLE platform.accounts(id text,role text,disabled integer);INSERT INTO platform.accounts VALUES('op','superadmin',0)");
  for (const file of ['006-service-connections.sql', '007-service-connection-assets.sql', '008-service-connection-agent-identity.sql', '009-service-connection-authorizations.sql'])
    await pool.query(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  const repository = new PgConnections(pool);
  const adapter = {} as ConnectionOnboardingAdapter;
  const service = new ServiceConnections(validateCatalog({nodes: [], profiles: []}), repository, {environment: 'remake50'}, new ConnectionOnboarding(repository, adapter));
  // 每类 130 条（两个环境交错），每 3 条共用一个时间戳；再放几条另一类和 client，它们不能出现在列表里。
  for (const kind of ['certificate', 'diagnostic', 'client'] as const) {
    const count = kind === 'client' ? 5 : 130;
    for (let i = 0; i < count; i++)
      await pool.query(`INSERT INTO platform.service_connection_assets(id,kind,environment,node_id,actor,created_at,state) VALUES($1,$2,$3,$4,'op',$5::timestamptz+make_interval(secs=>$6),'{"status":"complete"}')`,
        [randomUUID(), kind, i % 2 ? 'prod' : 'test', 'node-' + i, '2026-12-01T00:00:00Z', Math.floor(i / 3)]);
  }
  const read = (path: string, query = '') => service.read('op', [path], new URLSearchParams(query), undefined) as Promise<Page>;
  for (const [path, kind] of [['certificates', 'certificate'], ['diagnostics', 'diagnostic']] as const) {
    const expected = (await pool.query('SELECT id FROM platform.service_connection_assets WHERE kind=$1 ORDER BY created_at DESC,id DESC', [kind])).rows.map(row => row.id as string);
    await t.test(path + '：默认最近 100 条，带 has_more 与下一页游标，元素结构不变', async () => {
      const first = await read(path);
      assert.deepEqual(first.items.map(row => row.id), expected.slice(0, 100));
      assert.equal(first.has_more, true); assert.equal(first.next_cursor, expected[99]);
      assert.deepEqual(Object.keys(first.items[0]!).sort(), ['actor', 'created_at', 'environment', 'id', 'kind', 'node_id', 'state']);
      assert.ok(first.items.every(row => row.kind === kind), '另一类资产与 client 不在其中');
    });
    await t.test(path + '：按游标翻到末页，页间不重复不遗漏', async () => {
      for (const size of [1, 7, 100]) {
        const ids: string[] = [];
        for (let cursor = '', guard = 0;; guard++) {
          const page = await read(path, 'limit=' + size + (cursor ? '&cursor=' + cursor : ''));
          assert.ok(page.items.length <= size); ids.push(...page.items.map(row => row.id));
          if (!page.has_more) { assert.equal(page.next_cursor, null); break; }
          assert.equal(page.next_cursor, page.items.at(-1)!.id); cursor = page.next_cursor!; assert.ok(guard < 400);
        }
        assert.deepEqual(ids, expected, path + ' limit=' + size);
      }
    });
    await t.test(path + '：非法 limit、cursor 一律 400 INVALID_CONFIG', async () => {
      assert.equal((await read(path, 'limit=100')).items.length, 100);
      const bad = {code: 'INVALID_CONFIG', status: 400};
      for (const value of ['0', '101', '-1', '1.5', 'abc', '1e1', '0x10']) await assert.rejects(read(path, 'limit=' + value), bad, value);
      await assert.rejects(read(path, 'cursor=' + 'x'.repeat(161)), bad);
      await assert.rejects(read(path, 'cursor=' + randomUUID()), bad, '不存在的游标');
      await assert.rejects(read(path, 'cursor=not-a-uuid'), bad);
      const other = (await pool.query('SELECT id FROM platform.service_connection_assets WHERE kind<>$1 LIMIT 1', [kind])).rows[0].id;
      await assert.rejects(read(path, 'cursor=' + other), bad, '另一类资产不能作游标');
    });
  }
  await t.test('没有接入工具时仍是 503', async () => {
    const bare = new ServiceConnections(validateCatalog({nodes: [], profiles: []}), repository, {environment: 'remake50'});
    await assert.rejects(bare.read('op', ['certificates'], new URLSearchParams(), undefined), {code: 'MATERIAL_NOT_READY', status: 503});
  });
});
