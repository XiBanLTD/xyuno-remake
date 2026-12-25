import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {createManagementApp} from '../src/api/app.js';
import {BootstrapService} from '../src/business/bootstrap.js';
import {readApplicationAccess} from '../src/business/application-access-read.js';
import {PgApplicationSkRepository} from '../src/data/application-sk-repository.js';
import {RootAndDigestCredentials, LegacyResponseCleaner} from '../src/infrastructure/credentials.js';
import type {Principal} from '../src/ports/bootstrap.js';

// 特征测试：GET /api/access 在多租户、多应用、多设备数据下，各身份得到的响应逐字节固定。
// 期望值在 fixtures/access-read.golden.json，由改动前的逐行补查实现生成（UPDATE_GOLDEN=1 重新生成，仅在响应契约确需改变时使用）。
// 没有 ORDER BY 的语句按物理插入顺序返回，数据故意交错插入，覆盖「同一应用/设备/账号的子行在批量取回后仍保持原相对顺序」。

const goldenPath = new URL('./fixtures/access-read.golden.json', import.meta.url);
const ddl = `CREATE SCHEMA platform;
CREATE TABLE platform.accounts(id text PRIMARY KEY,name text NOT NULL,role text NOT NULL,parent_id text,disabled bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.dealer_plans(dealer_id text PRIMARY KEY,expires_at bigint NOT NULL,max_apps bigint NOT NULL DEFAULT 10,max_devices bigint NOT NULL DEFAULT 0,concurrency bigint NOT NULL DEFAULT 10,request_quota bigint NOT NULL DEFAULT 0,concurrency_max bigint NOT NULL DEFAULT 10,concurrency_editable bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.access_keys(id text PRIMARY KEY,account_id text NOT NULL,digest text UNIQUE NOT NULL,expires_at bigint NOT NULL,revoked bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.managed_apps(id text PRIMARY KEY,dealer_id text NOT NULL,name text NOT NULL,config text NOT NULL DEFAULT '{}',version bigint NOT NULL DEFAULT 1,disabled bigint NOT NULL DEFAULT 0,deleted_at bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.devices(id text PRIMARY KEY,dealer_id text NOT NULL,app_id text NOT NULL,name text NOT NULL,overrides text NOT NULL DEFAULT '{}',disabled bigint NOT NULL DEFAULT 0,expires_at bigint NOT NULL DEFAULT 0,request_quota bigint NOT NULL DEFAULT 0,concurrency bigint NOT NULL DEFAULT 1,assignment_version bigint NOT NULL DEFAULT 1,legacy bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.device_keys(id text PRIMARY KEY,device_id text NOT NULL,digest text UNIQUE NOT NULL,expires_at bigint NOT NULL,revoked bigint NOT NULL DEFAULT 0);
CREATE TABLE platform.device_deletions(device_id text PRIMARY KEY,deleted_at bigint NOT NULL);
CREATE TABLE platform.application_routes(app_id text NOT NULL,sn text NOT NULL,code text NOT NULL,synced_version bigint NOT NULL DEFAULT 0,PRIMARY KEY(app_id,sn));
CREATE TABLE platform.application_voice_routes(app_id text NOT NULL,voice_code text NOT NULL,sn text NOT NULL,code text NOT NULL,synced_version bigint NOT NULL DEFAULT 0,PRIMARY KEY(app_id,voice_code,sn));`;

const seed = `
INSERT INTO platform.accounts(id,name,role,parent_id,disabled) VALUES
 ('root','超级管理员','superadmin',NULL,0),('dealerA','代理商甲','dealer','root',0),('dealerB','代理商乙','dealer','root',0),
 ('dealerC','代理商丙（无应用）','dealer','root',0),('dealerD','代理商丁（无套餐）','dealer','root',1),
 ('adminX','普通管理员','admin','root',0),('user1','用户','user','adminX',0);
INSERT INTO platform.dealer_plans(dealer_id,expires_at,max_apps,max_devices,concurrency,request_quota,concurrency_max,concurrency_editable) VALUES
 ('root',0,99,0,7,0,9,1),('dealerA',1900000000,5,20,4,100,8,1),('dealerB',0,2,0,10,0,10,0),('dealerC',1,10,0,3,0,3,0),('adminX',0,10,0,10,0,10,0);
INSERT INTO platform.access_keys(id,account_id,digest,expires_at,revoked) VALUES
 ('ak-b1','dealerB','db1',0,0),('ak-r1','root','dr1',0,0),('ak-a1','dealerA','da1',1900000001,0),('ak-r2','root','dr2',5,1),
 ('ak-b2','dealerB','db2',0,1),('ak-d1','dealerD','dd1',0,0),('ak-b3','dealerB','db3',7,0),('ak-x1','adminX','dx1',0,0);
INSERT INTO platform.managed_apps(id,dealer_id,name,config,version,disabled,deleted_at) VALUES
 ('pa_a1','dealerA','应用A1','{"timbre_code":"v1","voice_codes":["v1","v2"],"profile_enabled":true}',3,0,0),
 ('pa_b1','dealerB','应用B1','{"timbre_code":"base"}',1,0,0),
 ('pa_a2','dealerA','应用A2（停用）','{"timbre_code":"v1"}',2,1,0),
 ('pa_a3','dealerA','应用A3（已删除）','{}',1,0,5),
 ('pa_a4','dealerA','应用A4（仅音色路由）','{"voice_codes":["v9"]}',1,0,0),
 ('pa_b2','dealerB','应用B2（无路由无设备）','{}',1,0,0),
 ('pa_r1','root','应用R1','{"timbre_code":"v1"}',1,0,0);
INSERT INTO platform.application_routes(app_id,sn,code,synced_version) VALUES
 ('pa_a1','sn-a1-1','app_u_a1_1',3),('pa_b1','sn-b1-1','app_u_b1_1',1),('pa_a1','sn-a1-2','app_u_a1_2',2),
 ('pa_r1','sn-r1-1','app_u_r1_1',1),('pa_a2','sn-a2-1','app_u_a2_1',0),('pa_a1','sn-a1-0','app_u_a1_0',3);
INSERT INTO platform.application_voice_routes(app_id,voice_code,sn,code,synced_version) VALUES
 ('pa_a1','v1','vsn-a1-1','vapp_a1_1',3),('pa_a4','v9','vsn-a4-1','vapp_a4_1',1),('pa_a1','v2','vsn-a1-2','vapp_a1_2',2),
 ('pa_a1','v1','vsn-a1-3','vapp_a1_3',1),('pa_r1','v1','vsn-r1-1','vapp_r1_1',1);
INSERT INTO platform.devices(id,dealer_id,app_id,name,overrides,disabled,expires_at,request_quota,assignment_version,legacy) VALUES
 ('dev1','dealerA','pa_a1','设备1','{}',0,0,0,1,0),('dev3','dealerB','pa_b1','设备3','{}',0,0,0,1,0),
 ('dev2','dealerA','pa_a1','设备2','{"timbre_code":"v2"}',0,1900000000,50,4,1),('dev4','dealerA','pa_a2','设备4','{}',1,0,0,2,0),
 ('dev5','dealerB','pa_b1','设备5（已删除）','{}',1,0,0,3,0),('dev6','dealerB','pa_b1','设备6（无密钥）','{}',0,0,0,1,0),
 ('dev7','dealerA','pa_a4','设备7','{"x":null}',0,0,0,1,0),('dev8','root','pa_r1','设备8','{}',0,0,0,1,0);
INSERT INTO platform.device_deletions(device_id,deleted_at) VALUES ('dev5',100);
INSERT INTO platform.device_keys(id,device_id,digest,expires_at,revoked) VALUES
 ('dk-3a','dev3','k3a',0,0),('dk-1a','dev1','k1a',0,1),('dk-2a','dev2','k2a',9,0),('dk-1b','dev1','k1b',0,0),
 ('dk-5a','dev5','k5a',0,1),('dk-7a','dev7','k7a',0,0),('dk-2b','dev2','k2b',0,0),('dk-8a','dev8','k8a',0,0),('dk-4a','dev4','k4a',3,1);`;

type Recorded = {status: number; body: string};
const identities: Record<string, Principal | null> = {
  超级管理员: {id: 'root', name: '超级管理员', role: 'superadmin'},
  代理商甲: {id: 'dealerA', name: '代理商甲', role: 'dealer'},
  代理商乙: {id: 'dealerB', name: '代理商乙', role: 'dealer'},
  代理商丙_无应用: {id: 'dealerC', name: '代理商丙', role: 'dealer'},
  代理商丁_无套餐: {id: 'dealerD', name: '代理商丁', role: 'dealer'},
  不存在的代理商: {id: 'ghost', name: '幽灵', role: 'dealer'},
  设备_无权限: {id: 'dev1', name: '设备1', role: 'device' as never},
  未认证: null,
};

test('GET /api/access 各身份的响应逐字节固定（多租户、多应用、多设备）', {timeout: 60000}, async t => {
  const postgres = temporaryPostgres(), pool = new pg.Pool(postgres.config);
  t.after(async () => { await pool.end(); postgres.close(); });
  await pool.query(ddl); await pool.query(seed);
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
    access: {mutate: async () => ({}), view: actor => readApplicationAccess(repository, actor)},
  }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + (server.address() as net.AddressInfo).port;
  const recorded: Record<string, Recorded> = {};
  for (const [name, principal] of Object.entries(identities)) {
    const response = await fetch(base + '/api/access', {headers: principal ? {authorization: 'Bearer ams-' + principal.id} : {}});
    recorded[name] = {status: response.status, body: await response.text()};
  }
  // 请求之间没有写入；重复请求必须得到完全相同的字节。
  const again = await fetch(base + '/api/access', {headers: {authorization: 'Bearer ams-root'}});
  assert.equal(await again.text(), recorded['超级管理员']!.body);

  // 结构性断言：即使黄金文件被误更新，这些事实也必须成立。
  const parsed = (name: string) => JSON.parse(recorded[name]!.body) as {accounts: any[]; applications: any[]; devices: any[]};
  const root = parsed('超级管理员');
  assert.deepEqual(root.accounts.map(a => a.id), ['root', 'dealerA', 'dealerB', 'dealerC', 'dealerD'], '只含 dealer 与 superadmin 账号，按物理顺序');
  assert.deepEqual(root.applications.map(a => a.id), ['pa_a1', 'pa_b1', 'pa_a2', 'pa_a4', 'pa_b2', 'pa_r1'], '已删除应用不出现');
  assert.deepEqual(root.devices.map(d => d.id), ['dev1', 'dev3', 'dev2', 'dev4', 'dev6', 'dev7', 'dev8'], '已删除设备不出现');
  assert.equal(root.accounts.find(a => a.id === 'dealerD').plan, null, '无套餐账号的 plan 为 null');
  assert.deepEqual(root.accounts[0].plan, {dealer_id: 'root', expires_at: 0, max_apps: 99, max_devices: 0, concurrency: 0, request_quota: 0, concurrency_max: 0, concurrency_editable: false, disabled: 0, owner_role: 'superadmin'});
  assert.deepEqual(root.accounts[0].keys.map((k: any) => k.id), ['ak-r1', 'ak-r2']);
  assert.deepEqual(root.accounts.find(a => a.id === 'dealerB').keys.map((k: any) => k.id), ['ak-b1', 'ak-b2', 'ak-b3']);
  assert.deepEqual(root.accounts.find(a => a.id === 'dealerC').keys, []);
  const a1 = root.applications.find(a => a.id === 'pa_a1');
  assert.equal(a1.device_count, 2); assert.deepEqual(a1.routes.map((r: any) => r.sn), ['sn-a1-1', 'sn-a1-2', 'sn-a1-0']);
  assert.equal(root.applications.find(a => a.id === 'pa_b1').device_count, 2, '已删除设备不计入数量');
  assert.equal(root.applications.find(a => a.id === 'pa_b2').device_count, 0);
  assert.deepEqual(root.devices.find(d => d.id === 'dev1').keys.map((k: any) => k.id), ['dk-1a', 'dk-1b']);
  assert.deepEqual(root.devices.find(d => d.id === 'dev6').keys, []);
  assert.deepEqual(parsed('代理商甲').applications.map(a => a.id), ['pa_a1', 'pa_a2', 'pa_a4']);
  assert.deepEqual(parsed('代理商甲').accounts.map(a => a.id), ['dealerA']);
  assert.deepEqual(parsed('代理商乙').devices.map(d => d.id), ['dev3', 'dev6']);
  assert.deepEqual(parsed('代理商丙_无应用'), {accounts: [parsed('代理商丙_无应用').accounts[0]], applications: [], devices: []});
  assert.equal(parsed('不存在的代理商').accounts.length, 0);
  assert.equal(recorded['设备_无权限']!.status, 403); assert.equal(recorded['未认证']!.status, 401);

  const golden = new URL(goldenPath);
  if (process.env.UPDATE_GOLDEN === '1') { mkdirSync(new URL('./fixtures/', import.meta.url), {recursive: true}); writeFileSync(golden, JSON.stringify(recorded, null, 1) + '\n'); }
  assert.deepEqual(recorded, JSON.parse(readFileSync(golden, 'utf8')), '与改动前实现生成的黄金响应逐字节一致');
});
