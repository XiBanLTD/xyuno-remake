// 起一个隔离的 v1 Client（临时 PostgreSQL、受控上游桩），并模拟网关与浏览器：
// /webapp2/api/v1/* 去前缀后转给 Client，Cookie 只在 /webapp2/ 下发送，写请求带页面 Origin。
// 复用 xinyuzhou-api 的 endpointFixture，不连任何外部服务。
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanups } from '../cleanup';
import { endpointFixture } from '../../../xyuno-backend/services/xinyuzhou-api/tests/helpers/endpoint-fixture.mjs';

process.env.XINYUZHOU_TEST_PG_BIN ??= '/opt/homebrew/bin';
// endpointFixture 默认把报告写进共享的临时目录，这里改用专属目录并在结束时删除。
const reportDirectory = mkdtempSync(join(tmpdir(), 'player-web-endpoint-'));
process.env.XYUNO_ENDPOINT_REPORT_DIR = reportDirectory;

export type Fixture = Awaited<ReturnType<typeof endpointFixture>>;

const realFetch = globalThis.fetch;
cleanups.push(() => { globalThis.fetch = realFetch; });
cleanups.unshift(() => rmSync(reportDirectory, { recursive: true, force: true }));

/** 与 node:test 的 TestContext 兼容的最小实现，供 endpointFixture 注册清理。 */
const context = { after: (stop: () => unknown) => { cleanups.push(stop); } };

// Business 模式：Client 与 Business 分进程、案卷归档开启，客服、举报、送审形成 Business 工单，
// 决定由 Business 经内部命令交给 Client 执行（与线上拓扑一致）。fixture.call 在每次调用时按这些环境变量选路，
// 同一进程里的测试文件按顺序运行，所以每个文件在 startClient 里设成自己需要的值：Business 模式设置，其余恢复进程启动时的值。
const splitEnvironment = { XYUNO_SPLIT_ENDPOINTS: '1', XYUNO_TEST_CASE_ARCHIVE: '1', XYUNO_CASE_TEST_LOOPBACK: '1' };
const baselineEnvironment = Object.fromEntries(Object.keys(splitEnvironment).map(key => [key, process.env[key]]));
function useEnvironment(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) value === undefined ? delete process.env[key] : (process.env[key] = value);
}
export async function startClient(name: string, fixtureOptions: Record<string, unknown> = {}) {
  const { business: split, ...rest } = fixtureOptions as { business?: boolean } & Record<string, unknown>;
  fixtureOptions = rest;
  useEnvironment(split ? splitEnvironment : baselineEnvironment);
  if (split) {
    // 控制面桩：超级管理员可管理两个租户；'dealer-b' 是 tenant-b 的运营身份（跨租户核对用）。
    const upstreamHandler = (req: any, res: any) => {
      const token = (req.headers.authorization || '').slice(7);
      const tenant = /^\/api\/admin-users\/(tenant-[ab])$/.exec(req.url)?.[1];
      const data = tenant && token === 'mk-root-fixture' ? { id: tenant, role: 'admin', disabled: false }
        : req.url === '/api/bootstrap' && token === 'dealer-b' ? { principal: { id: 'tenant-b', role: 'admin', tenant_id: 'tenant-b' } }
        : undefined;
      if (!data) return false;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
      return true;
    };
    fixtureOptions = { caseArchive: true, separateAdminDatabase: true, upstreamHandler, ...fixtureOptions };
  }
  const state = { tenant: 'tenant-a' };
  const mails: Array<{ email: string; code: string }> = [];
  const allocations = new Map<string, Record<string, string>>();
  let fixture: Fixture | undefined;
  const emailAuth = {
    appId: 'pa_player_' + randomBytes(4).toString('hex'),
    // v1 只接受内置协议版本，注册同意必须带同一版本。
    legalVersion: '2026-11-01-internal-test-1',
    publicOrigin: 'http://127.0.0.1',
    mailer: async (mail: { email: string; code: string }) => { mails.push(mail); return { requestId: 'mail-stub' }; },
    provision: async (subject: string) => {
      if (!allocations.has(subject)) {
        const id = randomBytes(12).toString('hex');
        allocations.set(subject, { app_id: emailAuth.appId, device_id: 'device_' + id, tenant_id: state.tenant, key_id: 'key_' + id, issued_sk: 'sk-' + id + '.' + randomBytes(32).toString('hex') });
      }
      const value = allocations.get(subject)!;
      // 受控上游桩只认登记过的 SK。
      fixture!.identities.set(value.issued_sk, { tenant_id: value.tenant_id, user_id: value.device_id, application_id: value.app_id, token_id: value.key_id, scopes: ['history:read', 'history:write', 'chat:text', 'chat:voice'] });
      return value;
    },
  };
  fixture = await endpointFixture(context, name, { ...fixtureOptions, config: { emailAuth } });
  /** Business 的运营接口（/admin/v1/product/*），默认以超级管理员身份调用；split 模式下经 Business 进程转发。 */
  const admin = (method: string, path: string, body?: unknown, options: Record<string, unknown> = {}) =>
    fixture!.call(method, '/admin/v1/product/' + path, body, { actor: 'root', ...options });
  /**
   * Business → Client 的内部命令通道（决定经它交给 Client 执行）。split 模式下可以让下一条命令在到达 Client 之前丢失：
   * Business 已保存决定，但 Client 没有执行，工单进入 unknown；对账（reconcile）后才执行。
   */
  let commands: { loseNext(): void; pending(): boolean } | undefined;
  if (split) {
    const peer = fixture.reviewPeer, clientOrigin = peer.origin;
    let lose = false;
    const proxy = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      if (lose && req.headers['x-case-attempt']) { lose = false; return; }
      const { host, connection, ...headers } = req.headers;
      const response = await realFetch(clientOrigin + req.url, { method: req.method, headers: headers as Record<string, string>, body: chunks.length ? Buffer.concat(chunks) : undefined });
      res.writeHead(response.status, { 'Content-Type': 'application/json' });
      res.end(Buffer.from(await response.arrayBuffer()));
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    cleanups.push(() => { proxy.closeAllConnections(); proxy.close(); });
    peer.origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
    peer.timeoutMs = 350;
    commands = { loseNext() { lose = true; }, pending: () => lose };
  }
  return { fixture, mails, allocations, emailAuth, admin, state, commands };
}

/** 一个浏览器：独立 Cookie 罐，请求按 /webapp2/ 前缀映射到 Client。 */
export function createBrowser(origin: string) {
  const jar = new Map<string, string>();
  const requests: Array<{ method: string; url: string; status: number }> = [];
  // 响应丢失：请求已到达并在服务端执行，但浏览器没有收到回应（断网、超时）。
  const lost: Array<{ match: (method: string, url: string) => boolean; times: number }> = [];
  const browserFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    // Client 与上游桩同在本进程，它们的出站请求不经过浏览器。
    if (!url.startsWith('/webapp2/')) return realFetch(input, init);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    if (jar.size) headers.set('Cookie', [...jar].map(([name, value]) => name + '=' + value).join('; '));
    // 浏览器对同源 POST 带 Origin；GET 不带。
    if (method !== 'GET' && method !== 'HEAD') headers.set('Origin', origin);
    const response = await realFetch(origin + url.slice('/webapp2'.length), { ...init, headers, redirect: 'manual' });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';');
      const [name, ...value] = pair.split('=');
      const maxAge = attributes.map(item => item.trim().toLowerCase()).find(item => item.startsWith('max-age='));
      const path = attributes.map(item => item.trim()).find(item => item.toLowerCase().startsWith('path='))?.slice(5);
      if (path !== '/webapp2/') throw new Error('Cookie Path 应为 /webapp2/：' + line);
      if (maxAge === 'max-age=0') jar.delete(name.trim());
      else jar.set(name.trim(), value.join('='));
    }
    requests.push({ method, url, status: response.status });
    const fault = lost.find(item => item.times > 0 && item.match(method, url));
    if (fault) { fault.times--; await response.arrayBuffer(); throw new TypeError('fetch failed'); }
    return response;
  }) as typeof fetch;
  return {
    jar,
    requests,
    /** 让匹配的下 n 个请求在服务端执行后丢失响应。 */
    loseResponse(match: (method: string, url: string) => boolean, times = 1) { lost.push({ match, times }); },
    /** 之后的 fetch 都由这个浏览器发出。 */
    use() { globalThis.fetch = browserFetch; },
    cookieNames: () => [...jar.keys()],
  };
}
/** 注册一个新账号（各自独立的浏览器与 Cookie 罐）。as() 切回该账号：激活它的浏览器并重新安装会话、启用业务工作区。 */
let registrations = 0;
export async function registerPlayer(client: Awaited<ReturnType<typeof startClient>>, label: string, browser = createBrowser(client.fixture.base), tenant = 'tenant-a', friendCode?: string) {
  const { emailAuthRequest } = await import('../../packages/web-shared/src/services/email-auth');
  const { GatewayApi } = await import('../../packages/web-shared/src/services/api');
  const { installBrowserSession } = await import('../../packages/web-shared/src/services/browser-session');
  const { registrationBody } = await import('../../apps/player-web/src/services/registration-body');
  browser.use();
  const email = `${label}${Date.now()}${registrations++}@qq.com`.toLowerCase();
  await emailAuthRequest('email-code', { email });
  const code = client.mails.findLast(mail => mail.email === email)!.code;
  client.state.tenant = tenant;
  const session = await emailAuthRequest<any>('register', registrationBody({
    email, password: 'Player-Web-Password-1', code, identityMode: 'xiaohongshu_id', identity: '9' + String(Date.now()).slice(-9) + registrations, legalVersion: client.emailAuth.legalVersion, friendCode,
  }));
  client.state.tenant = 'tenant-a';
  const open = async () => {
    browser.use();
    const api = new GatewayApi(installBrowserSession(session));
    const consent = await api.request<{ accepted: boolean; version: string }>('webapp/consent');
    if (!consent.accepted) await api.request('webapp/consent', 'POST', { version: consent.version, accepted: true });
    await api.enableBusiness();
    return { api, business: api.business!, session };
  };
  const first = await open();
  return { ...first, browser, session, email, as: open };
}
/**
 * 该玩家的业务客户端，可与其他玩家交替使用：换人时重新安装该玩家的会话（页面端同一时刻只有一个当前会话）并切到其浏览器。
 * 同一玩家连续使用不重复打开。
 */
let activePlayer: unknown;
export function acting(player: { as: () => Promise<{ business: any }>; browser: ReturnType<typeof createBrowser> }) {
  let business: any;
  const current = async () => {
    if (activePlayer !== player || !business) { business = (await player.as()).business; activePlayer = player; }
    player.browser.use();
    return business;
  };
  const call = (method: 'read' | 'write' | 'list') => async (...args: any[]) => (await current())[method](...args);
  /** 以该玩家的身份上传图片（POST /assets）。 */
  const upload = async (file: File) => (await current()).api.imageUpload(file) as Promise<{ id: string; url: string }>;
  return { upload, read: call('read') as (path: string) => Promise<any>, write: call('write') as (path: string, method: string, body: any, key?: string) => Promise<any>, list: call('list') as (path: string) => Promise<any[]> };
}
