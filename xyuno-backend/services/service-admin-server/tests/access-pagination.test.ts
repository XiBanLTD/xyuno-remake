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
INSERT INTO platform.device_keys(id,device_id,digest,expires_at) SELECT 'dk'||id,id,'dd'||id,0 FROM platform.devices;`;
type Page = {has_more: boolean; next_cursor: string | null; accounts?: {id: string; keys: unknown[]; plan: unknown}[]; applications?: {id: string; device_count: number; routes: unknown[]}[]; devices?: {id: string; keys: {id: string}[]}[]};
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
      assert.deepEqual(Object.keys(first).sort(), [collection, 'has_more', 'next_cursor'].sort());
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
      const result = await get(bad); assert.equal(result.status, 400, bad); assert.equal(typeof result.body.error.message, 'string');
    }
    assert.equal((await get('?collection=devices', 'device')).status, 403);
  });
});
