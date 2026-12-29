// 起一个隔离的 v1 Client（临时 PostgreSQL、受控上游桩），并模拟网关与浏览器：
// /webapp2/api/v1/* 去前缀后转给 Client，Cookie 只在 /webapp2/ 下发送，写请求带页面 Origin。
// 复用 xinyuzhou-api 的 endpointFixture，不连任何外部服务。
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'bun:test';
import { endpointFixture } from '../../../xyuno-backend/services/xinyuzhou-api/tests/helpers/endpoint-fixture.mjs';

process.env.XINYUZHOU_TEST_PG_BIN ??= '/opt/homebrew/bin';
// endpointFixture 默认把报告写进共享的临时目录，这里改用专属目录并在结束时删除。
const reportDirectory = mkdtempSync(join(tmpdir(), 'player-web-endpoint-'));
process.env.XYUNO_ENDPOINT_REPORT_DIR = reportDirectory;

export type Fixture = Awaited<ReturnType<typeof endpointFixture>>;

const cleanups: Array<() => unknown> = [];
afterAll(async () => {
  for (const stop of cleanups.reverse()) await stop();
  globalThis.fetch = realFetch;
  rmSync(reportDirectory, { recursive: true, force: true });
});
const realFetch = globalThis.fetch;

/** 与 node:test 的 TestContext 兼容的最小实现，供 endpointFixture 注册清理。 */
const context = { after: (stop: () => unknown) => { cleanups.push(stop); } };

export async function startClient(name: string, fixtureOptions: Record<string, unknown> = {}) {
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
        allocations.set(subject, { app_id: emailAuth.appId, device_id: 'device_' + id, tenant_id: 'tenant-a', key_id: 'key_' + id, issued_sk: 'sk-' + id + '.' + randomBytes(32).toString('hex') });
      }
      const value = allocations.get(subject)!;
      // 受控上游桩只认登记过的 SK。
      fixture!.identities.set(value.issued_sk, { tenant_id: value.tenant_id, user_id: value.device_id, application_id: value.app_id, token_id: value.key_id, scopes: ['history:read', 'history:write', 'chat:text'] });
      return value;
    },
  };
  fixture = await endpointFixture(context, name, { ...fixtureOptions, config: { emailAuth } });
  return { fixture, mails, allocations, emailAuth };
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
export async function registerPlayer(client: Awaited<ReturnType<typeof startClient>>, label: string, browser = createBrowser(client.fixture.base)) {
  const { emailAuthRequest } = await import('../../packages/web-shared/src/services/email-auth');
  const { GatewayApi } = await import('../../packages/web-shared/src/services/api');
  const { installBrowserSession } = await import('../../packages/web-shared/src/services/browser-session');
  const { registrationBody } = await import('../../apps/player-web/src/services/registration-body');
  browser.use();
  const email = `${label}${Date.now()}${registrations++}@qq.com`.toLowerCase();
  await emailAuthRequest('email-code', { email });
  const code = client.mails.findLast(mail => mail.email === email)!.code;
  const session = await emailAuthRequest<any>('register', registrationBody({
    email, password: 'Player-Web-Password-1', code, identityMode: 'xiaohongshu_id', identity: '9' + String(Date.now()).slice(-9) + registrations, legalVersion: client.emailAuth.legalVersion,
  }));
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
