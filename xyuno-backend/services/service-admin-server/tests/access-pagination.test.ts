import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {createManagementApp} from '../src/api/app.js';
import {BootstrapService} from '../src/business/bootstrap.js';
import {readApplicationAccess} from '../src/business/application-access-read.js';
import {PgApplicationSkRepository} from '../src/data/application-sk-repository.js';
import {RootAndDigestCredentials, LegacyResponseCleaner} from '../src/infrastructure/credentials.js';
import type {Principal} from '../src/ports/bootstrap.js';
// PG13：/api/access 默认仍返回全部三个集合（与 Python 控制面对照一致，见 access-read-characterization）。
// 只有带 collection 时才按 id 分页，只返回该集合，带 has_more 与 next_cursor。
const ddl = `CREATE SCHEMA platform;
CREATE TABLE platform.accounts(id text PRIMARY KEY,name text NOT NULL,role text NOT NULL,parent_id text,disabled bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.dealer_plans(dealer_id text PRIMARY KEY,expires_at bigint NOT NULL,max_apps bigint NOT NULL DEFAULT 10,max_devices bigint NOT NULL DEFAULT 0,concurrency bigint NOT NULL DEFAULT 10,request_quota bigint NOT NULL DEFAULT 0,concurrency_max bigint NOT NULL DEFAULT 10,concurrency_editable bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.access_keys(id text PRIMARY KEY,account_id text NOT NULL,digest text UNIQUE NOT NULL,expires_at bigint NOT NULL,revoked bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.managed_apps(id text PRIMARY KEY,dealer_id text NOT NULL,name text NOT NULL,config text NOT NULL DEFAULT '{}',version bigint NOT NULL DEFAULT 1,disabled bigint NOT NULL DEFAULT 0,deleted_at bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.devices(id text PRIMARY KEY,dealer_id text NOT NULL,app_id text NOT NULL,name text NOT NULL,overrides text NOT NULL DEFAULT '{}',disabled bigint NOT NULL DEFAULT 0,expires_at bigint NOT NULL DEFAULT 0,request_quota bigint NOT NULL DEFAULT 0,assignment_version bigint NOT NULL DEFAULT 1,legacy bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.device_keys(id text PRIMARY KEY,device_id text NOT NULL,digest text UNIQUE NOT NULL,expires_at bigint NOT NULL,revoked bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.device_deletions(device_id text PRIMARY KEY,deleted_at bigint NOT NULL);
CREATE TABLE platform.application_routes(app_id text NOT NULL,sn text NOT NULL,code text NOT NULL,synced_version bigint NOT NULL DEFAULT 0,PRIMARY KEY(app_id,sn));
CREATE TABLE platform.application_voice_routes(app_id text NOT NULL,voice_code text NOT NULL,sn text NOT NULL,code text NOT NULL,synced_version bigint NOT NULL DEFAULT 0,PRIMARY KEY(app_id,voice_code,sn));
INSERT INTO platform.accounts(id,name,role,parent_id) VALUES('root','超级管理员','superadmin',NULL);
INSERT INTO platform.accounts(id,name,role,parent_id) SELECT 'dealer'||lpad(g::text,3,'0'),'代理商'||g,'dealer','root' FROM generate_series(1,130) g;
INSERT INTO platform.accounts(id,name,role,parent_id) VALUES('user1','用户','user','root');
INSERT INTO platform.dealer_plans(dealer_id,expires_at) SELECT id,0 FROM platform.accounts WHERE role<>'user';
INSERT INTO platform.access_keys(id,account_id,digest,expires_at) SELECT 'ak'||id||k,id,'ad'||id||k,0 FROM platform.accounts a,generate_series(1,2) k WHERE role<>'user';
-- 应用交错插入，物理顺序与 id 顺序不同；dealer001 拥有其中三分之一。
INSERT INTO platform.managed_apps(id,dealer_id,name) SELECT 'pa'||lpad((131-g)::text,3,'0'),CASE WHEN g%3=0 THEN 'dealer001' ELSE 'dealer002' END,'应用'||g FROM generate_series(1,130) g;
INSERT INTO platform.managed_apps(id,dealer_id,name,deleted_at) VALUES('pa999','dealer001','已删除',5);
INSERT INTO platform.application_routes(app_id,sn,code) SELECT id,'sn-'||id,'c-'||id FROM platform.managed_apps WHERE deleted_at=0;
INSERT INTO platform.application_voice_routes(app_id,voice_code,sn,code) SELECT id,'v','vs-'||id,'vc-'||id FROM platform.managed_apps WHERE deleted_at=0;
INSERT INTO platform.devices(id,dealer_id,app_id,name) SELECT 'dev'||lpad((261-g)::text,3,'0'),CASE WHEN g%2=0 THEN 'dealer001' ELSE 'dealer002' END,'pa'||lpad((g%130+1)::text,3,'0'),'设备'||g FROM generate_series(1,260) g;
INSERT INTO platform.device_deletions(device_id,deleted_at) VALUES('dev010',1),('dev011',1);
INSERT INTO platform.device_keys(id,device_id,digest,expires_at) SELECT 'dk'||id,id,'dd'||id,0 FROM platform.devices;
UPDATE platform.accounts SET disabled=1 WHERE id IN ('dealer005','dealer006');
UPDATE platform.managed_apps SET disabled=1 WHERE id LIKE 'pa01%';
UPDATE platform.devices SET disabled=1 WHERE id LIKE 'dev02%';`;
type Page = {has_more: boolean; next_cursor: string | null; total: number; accounts?: {id: string; keys: unknown[]; plan: unknown}[]; applications?: {id: string; device_count: number; routes: unknown[]}[]; devices?: {id: string; keys: {id: string}[]}[]};
const identities: Record<string, Principal | null> = {
  root: {id: 'root', name: '超级管理员', role: 'superadmin'},
  dealer001: {id: 'dealer001', name: '代理商1', role: 'dealer'},
  device: {id: 'dev001', name: '设备', role: 'device' as never},
};
test('GET /api/access 默认全量不变，collection 参数按 id 分页', {timeout: 120000}, async t => {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query(ddl);
  const repository = new PgApplicationSkRepository(pool);
  const bootstrap = new BootstrapService(
    {findActiveManagementPrincipal: async () => undefined, listDealerApplications: async () => []},
    new RootAndDigestCredentials('service-root'),
    {settings: {}, voices: [], clientUrl: '', configuredSnCount: 0, promptVariable: ''}, undefined,
    async header => {
      const found = Object.values(identities).find(p => p && 'Bearer ams-' + p.id === header);
      if (!found) throw new Error('unexpected session ' + header);
      return found;
    });
  const server = http.createServer(createManagementApp(bootstrap, new LegacyResponseCleaner([]), {
    access: {mutate: async () => ({}), view: (actor, page) => readApplicationAccess(repository, actor, page)},
  }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + (server.address() as net.AddressInfo).port;
  const get = async (query: string, actor = 'root') => {
    const response = await fetch(base + '/api/access' + query, {headers: {authorization: 'Bearer ams-' + identities[actor]!.id}});
    return {status: response.status, body: await response.json() as any};
  };
  const full = (await get('')).body as {accounts: {id: string}[]; applications: {id: string}[]; devices: {id: string}[]};
  const sorted = (rows: {id: string}[]) => rows.map(row => row.id).sort();
  await t.test('不带参数：仍是三个集合的全量，没有分页字段', async () => {
    assert.deepEqual(Object.keys(full), ['accounts', 'applications', 'devices']);
    assert.equal(full.accounts.length, 131); assert.equal(full.applications.length, 130); assert.equal(full.devices.length, 258);
  });
  for (const collection of ['accounts', 'applications', 'devices'] as const) {
    await t.test(collection + '：默认 50 条，翻页不重不漏，与全量一致', async () => {
      const first = (await get('?collection=' + collection)).body as Page;
      assert.deepEqual(Object.keys(first).sort(), [collection, 'has_more', 'next_cursor', 'total'].sort());
      assert.equal(first.total, full[collection].length);
      assert.equal(first[collection]!.length, 50); assert.equal(first.has_more, true); assert.equal(first.next_cursor, first[collection]!.at(-1)!.id);
      for (const size of [1, 37, 100]) {
        const ids: string[] = [];
        for (let cursor = '', guard = 0;; guard++) {
          const page = (await get('?collection=' + collection + '&limit=' + size + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))).body as Page;
          ids.push(...page[collection]!.map(row => row.id));
          if (!page.has_more) { assert.equal(page.next_cursor, null); break; }
          cursor = page.next_cursor!; assert.ok(guard < 400);
        }
        assert.deepEqual(ids, [...ids].sort(), 'id 升序');
        assert.deepEqual(ids, sorted(full[collection]), collection + ' limit=' + size);
      }
    });
  }
  await t.test('分页里的元素与全量里的同一元素逐字段相同（补查结果、keys、routes、plan）', async () => {
    for (const collection of ['accounts', 'applications', 'devices'] as const) {
      const page = (await get('?collection=' + collection + '&limit=100&cursor=' + (collection === 'devices' ? 'dev100' : collection === 'applications' ? 'pa040' : 'dealer040'))).body as Page;
      assert.ok(page[collection]!.length > 0);
      for (const row of page[collection]!) assert.deepEqual(row, (full[collection] as {id: string}[]).find(other => other.id === row.id));
    }
  });
  await t.test('代理商只看到自己的记录；已删除的应用与设备不出现', async () => {
    const dealer = (await get('?collection=applications&limit=100', 'dealer001')).body as Page;
    assert.ok(dealer.applications!.length > 0 && dealer.applications!.every(app => !['pa999'].includes(app.id)));
    const everything = (await get('', 'dealer001')).body as typeof full;
    assert.deepEqual(sorted(dealer.applications!), sorted(everything.applications));
    const devices = (await get('?collection=devices&limit=100', 'dealer001')).body as Page;
    assert.deepEqual(sorted(devices.devices!), sorted(everything.devices).slice(0, 100));
    assert.deepEqual((await get('?collection=accounts', 'dealer001')).body.accounts.map((a: {id: string}) => a.id), ['dealer001']);
    const all = (await get('?collection=devices&limit=100')).body as Page, ids = new Set(all.devices!.map(d => d.id));
    assert.equal(ids.has('dev010'), false);
  });
  await t.test('非法参数 400；缺 collection 的 limit/cursor 同样 400；设备身份 403', async () => {
    assert.equal((await get('?collection=devices&limit=100')).status, 200);
    for (const bad of ['?collection=other', '?limit=10', '?cursor=pa001', '?collection=devices&limit=0', '?collection=devices&limit=101', '?collection=devices&limit=-1',
      '?collection=devices&limit=1.5', '?collection=devices&limit=abc', '?collection=devices&limit=1e1', '?collection=devices&cursor=' + 'x'.repeat(257)]) {
      const result = await get(bad); assert.equal(result.status, 400, bad); assert.equal(typeof result.body.error.message, 'string'); assert.equal(result.body.error.code, 'invalid_pagination', bad);
    }
    assert.equal((await get('?collection=devices', 'device')).status, 403);
  });
  type Row = {id: string; name: string; disabled: number; role?: string; dealer_id?: string; app_id?: string};
  const fullRows = full as unknown as Record<'accounts' | 'applications' | 'devices', Row[]>;
  const oracle = (collection: 'accounts' | 'applications' | 'devices', match: (row: Row) => boolean) => fullRows[collection].filter(match).map(row => row.id).sort();
  const contains = (row: Row, text: string, columns: (keyof Row)[]) => columns.some(column => String(row[column]).toLowerCase().includes(text.toLowerCase()));
  const walk = async (query: string, collection: 'accounts' | 'applications' | 'devices', size: number, actor = 'root') => {
    const ids: string[] = [], totals = new Set<number>();
    for (let cursor = '', guard = 0;; guard++) {
      const page = (await get('?collection=' + collection + '&limit=' + size + query + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), actor)).body as Page;
      ids.push(...page[collection]!.map(row => row.id)); totals.add(page.total);
      if (!page.has_more) { assert.equal(page.next_cursor, null); break; }
      cursor = page.next_cursor!; assert.ok(guard < 400);
    }
    return {ids, totals: [...totals]};
  };
  await t.test('q 在 SQL 里按名称与编号子串搜索（不区分大小写），翻页不重不漏，total 与结果数一致', async () => {
    for (const [collection, text, columns] of [['applications', '应用1', ['name', 'id', 'dealer_id']], ['applications', 'PA01', ['name', 'id', 'dealer_id']], ['devices', '设备2', ['name', 'id', 'app_id']], ['devices', 'DEV1', ['name', 'id', 'app_id']], ['accounts', '代理商12', ['name', 'id']], ['accounts', 'DEALER1', ['name', 'id']]] as const) {
      const expected = oracle(collection, row => contains(row, text, columns as unknown as (keyof Row)[]));
      assert.ok(expected.length > 1, collection + text);
      for (const size of [1, 13, 100]) {
        const result = await walk('&q=' + encodeURIComponent(text), collection, size);
        assert.deepEqual(result.ids, expected, collection + ' ' + text + ' ' + size); assert.deepEqual(result.totals, [expected.length]);
      }
    }
    // %、_ 与引号不是通配符或语法，按字面子串匹配，没有命中。
    for (const text of ['%', '_', "'", "' OR '1'='1", '\\']) {
      const page = (await get('?collection=applications&q=' + encodeURIComponent(text))).body as Page;
      assert.equal(page.total, 0, text); assert.deepEqual(page.applications, []); assert.equal(page.has_more, false); assert.equal(page.next_cursor, null);
    }
    assert.equal(((await get('?collection=applications&q=%20%20')).body as Page).total, 130, '纯空白按未传处理');
  });
  await t.test('disabled、role、dealer_id、app_id 精确筛选，可与 q 组合，total 对应同一条件', async () => {
    const cases: [string, 'accounts' | 'applications' | 'devices', (row: Row) => boolean][] = [
      ['&disabled=1', 'applications', row => !!row.disabled], ['&disabled=0', 'applications', row => !row.disabled],
      ['&disabled=1', 'devices', row => !!row.disabled], ['&disabled=1', 'accounts', row => !!row.disabled],
      ['&role=dealer', 'accounts', row => row.role === 'dealer'], ['&role=superadmin', 'accounts', row => row.role === 'superadmin'],
      ['&role=dealer&disabled=0', 'accounts', row => row.role === 'dealer' && !row.disabled],
      ['&dealer_id=dealer001', 'applications', row => row.dealer_id === 'dealer001'], ['&dealer_id=dealer002', 'devices', row => row.dealer_id === 'dealer002'],
      ['&app_id=pa005', 'devices', row => row.app_id === 'pa005'],
      ['&dealer_id=dealer001&disabled=0&q=%E5%BA%94%E7%94%A81', 'applications', row => row.dealer_id === 'dealer001' && !row.disabled && contains(row, '应用1', ['name', 'id', 'dealer_id'])],
    ];
    for (const [query, collection, match] of cases) {
      const expected = oracle(collection, match);
      assert.ok(expected.length > 0, query);
      const result = await walk(query, collection, 7);
      assert.deepEqual(result.ids, expected, collection + query); assert.deepEqual(result.totals, [expected.length], collection + query);
    }
    assert.equal(oracle('applications', row => !!row.disabled).length, 10);
  });
  await t.test('ids 按编号批量读取：不存在与已删除的不返回，元素与全量一致', async () => {
    const page = (await get('?collection=devices&ids=dev001,dev010,dev011,nope,dev002')).body as Page;
    assert.deepEqual(page.devices!.map(row => row.id), ['dev001', 'dev002']); assert.equal(page.total, 2); assert.equal(page.has_more, false);
    for (const row of page.devices!) assert.deepEqual(row, full.devices.find(other => other.id === row.id));
    assert.deepEqual(((await get('?collection=applications&ids=pa999,pa001')).body as Page).applications!.map(row => row.id), ['pa001']);
    assert.deepEqual(((await get('?collection=accounts&ids=root,user1,dealer002')).body as Page).accounts!.map(row => row.id), ['dealer002', 'root']);
    const hundred = Array.from({length: 100}, (_, i) => 'dev' + String(i + 1).padStart(3, '0')).join(',');
    assert.equal(((await get('?collection=devices&limit=100&ids=' + hundred)).body as Page).total, 98);
  });
  await t.test('代理商的搜索、筛选、ids 与 total 都限于自己的记录', async () => {
    const own = oracle('applications', row => row.dealer_id === 'dealer001');
    const ownResult = await walk('&q=pa', 'applications', 9, 'dealer001');
    assert.deepEqual(ownResult.ids, own); assert.deepEqual(ownResult.totals, [own.length]);
    const other = fullRows.applications.find(row => row.dealer_id === 'dealer002')!.id, mine = own[0]!;
    const byIds = (await get('?collection=applications&ids=' + other + ',' + mine, 'dealer001')).body as Page;
    assert.deepEqual(byIds.applications!.map(row => row.id), [mine]); assert.equal(byIds.total, 1);
    assert.equal(((await get('?collection=applications&dealer_id=dealer002', 'dealer001')).body as Page).total, 0);
    assert.equal(((await get('?collection=devices&app_id=' + other, 'dealer001')).body as Page).devices!.every(row => (full.devices.find(d => d.id === row.id) as unknown as Row).dealer_id === 'dealer001'), true);
    const accounts = (await get('?collection=accounts&role=dealer', 'dealer001')).body as Page;
    assert.deepEqual(accounts.accounts!.map(row => row.id), ['dealer001']); assert.equal(accounts.total, 1);
    assert.equal(((await get('?collection=accounts&q=%E4%BB%A3%E7%90%86%E5%95%861', 'dealer001')).body as Page).total, 1);
    assert.equal(((await get('?collection=accounts&q=%E4%BB%A3%E7%90%86%E5%95%8620', 'dealer001')).body as Page).total, 0);
    assert.equal((await get('?collection=devices&q=a', 'device')).status, 403);
  });
  await t.test('筛选参数非法 400 invalid_field；缺 collection 时筛选参数被忽略；空值按未传', async () => {
    const tooMany = Array.from({length: 101}, (_, i) => 'x' + i).join(',');
    for (const bad of ['?collection=applications&role=dealer', '?collection=accounts&dealer_id=a', '?collection=accounts&app_id=a', '?collection=applications&app_id=a', '?collection=accounts&role=user',
      '?collection=devices&disabled=2', '?collection=devices&disabled=true', '?collection=devices&q=' + 'x'.repeat(81), '?collection=devices&ids=a,,b', '?collection=devices&ids=' + tooMany, '?collection=devices&ids=' + 'x'.repeat(257), '?collection=devices&dealer_id=' + 'x'.repeat(257)]) {
      const result = await get(bad); assert.equal(result.status, 400, bad); assert.equal(result.body.error.code, 'invalid_field', bad);
    }
    const bogus = await get('?collection=bogus&q=a'); assert.equal(bogus.status, 400); assert.equal(bogus.body.error.code, 'invalid_pagination');
    // 没有 collection 时这些参数与其他未知参数一样被忽略，仍是全量（旧行为，如 ?dealer_id=b）。
    for (const ignored of ['?q=a', '?disabled=1', '?role=dealer', '?dealer_id=a', '?app_id=a', '?ids=a', '?dealer_id=dealer001&q=zzz']) {
      const result = await get(ignored); assert.equal(result.status, 200, ignored); assert.deepEqual(Object.keys(result.body), ['accounts', 'applications', 'devices'], ignored);
      assert.deepEqual(result.body, full, ignored);
    }
    assert.deepEqual(Object.keys((await get('?q=&disabled=&role=&dealer_id=&app_id=&ids=')).body), ['accounts', 'applications', 'devices']);
    assert.equal(((await get('?collection=devices&q=&disabled=&ids=')).body as Page).total, 258);
  });
});
