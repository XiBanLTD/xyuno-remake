// 玩家端登录与会话 × 真实本地 v1 Client（隔离库）。
// 直接运行玩家端自己的 emailAuthRequest、GatewayApi、BusinessWorkspace，
// 经模拟网关（去 /webapp2 前缀、Cookie Path=/webapp2/、页面 Origin）访问 Client。
import { beforeAll, describe, expect, test } from 'bun:test';
import { emailAuthRequest } from '../../packages/web-shared/src/services/email-auth';
import { ApiError, GatewayApi } from '../../packages/web-shared/src/services/api';
import { BusinessWorkspace } from '../../packages/web-shared/src/services/business';
import { clearBrowserSession, installBrowserSession, type BrowserSession } from '../../packages/web-shared/src/services/browser-session';
import { registrationBody } from '../../apps/player-web/src/services/registration-body';
import { createBrowser, startClient } from './client-harness';

const events: Event[] = [];
(globalThis as any).window = { isSecureContext: true, dispatchEvent: (event: Event) => { events.push(event); return true; }, addEventListener() {}, removeEventListener() {} };

let client: Awaited<ReturnType<typeof startClient>>;
let origin: string;

beforeAll(async () => {
  client = await startClient('player_auth');
  origin = client.fixture.base;
  // 浏览器页面的源即 Client 的 WEBAPP2_PUBLIC_ORIGIN（harness 把它设成了 Client 自己的地址）。
}, 120_000);

let sequence = 0;
async function register(browser: ReturnType<typeof createBrowser>, label: string): Promise<BrowserSession & { email: string; password: string }> {
  browser.use();
  const email = `${label}${Date.now()}${sequence++}@qq.com`.toLowerCase();
  const password = 'Player-Web-Password-1';
  await emailAuthRequest('email-code', { email });
  const code = client.mails.findLast(mail => mail.email === email)!.code;
  const session = await emailAuthRequest<BrowserSession>('register', registrationBody({
    email, password, code, identityMode: 'xiaohongshu_id', identity: '9' + String(Date.now()).slice(-9) + sequence, legalVersion: client.emailAuth.legalVersion,
  }));
  return { ...session, email, password };
}
/** 与 store.connect 相同的顺序：安装会话、读平台能力与同意、启用业务工作区并读取目录。 */
async function open(session: BrowserSession) {
  const api = new GatewayApi(installBrowserSession(session));
  const capabilities = await api.request<Record<string, unknown>>('capabilities');
  const consent = await api.request<{ accepted: boolean; version: string }>('webapp/consent');
  if (!consent.accepted) await api.request('webapp/consent', 'POST', { version: consent.version, accepted: true });
  await api.request('configurations');
  await api.enableBusiness();
  const loaded = await api.business!.load();
  return { api, capabilities, loaded };
}
const character = (name: string) => ({ kind: 'character', name, content: { identity: '测试角色', personality: '安静', opening: '你好。' } });

describe('认证能力与协议', () => {
  test('capabilities 与 /api/v1/legal 符合玩家端的假设', async () => {
    createBrowser(origin).use();
    const capabilities = await emailAuthRequest<Record<string, unknown>>('capabilities');
    expect(capabilities).toMatchObject({ email: true, registration: true, registration_identity_required: true, password_reset: true, code_digits: 4, reset_code_digits: 6 });
    const legal = await (await fetch('/webapp2/api/v1/legal')).json() as { version: string; documents: Array<{ id: string; blocks: unknown[] }> };
    expect(legal.version).toBe(client.emailAuth.legalVersion);
    expect(legal.documents.map(item => item.id).sort()).toEqual(['privacy', 'terms']);
    expect((await fetch('/webapp2/app2-api/health').then(response => response.json()) as { business_available: boolean }).business_available).toBe(true);
  });

  test('裁剪后的认证动作：未登录反馈不再发请求', async () => {
    const browser = createBrowser(origin);
    browser.use();
    const error = await emailAuthRequest('feedback', { email: 'x@qq.com' }).catch(value => value);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('invalid_path');
    expect(browser.requests).toHaveLength(0);
  });
  test('找回密码：6 位码，应答不披露邮箱是否注册；重置后旧密码与旧会话失效，新密码可登录，码只能用一次', async () => {
    const browser = createBrowser(origin);
    const player = await register(browser, 'reset');
    const mailsFor = (email: string) => client.mails.filter(mail => mail.email === email);
    const before = mailsFor(player.email).length;
    const known = await emailAuthRequest<Record<string, unknown>>('reset-code', { email: player.email });
    const stranger = await emailAuthRequest<Record<string, unknown>>('reset-code', { email: 'nobody' + Date.now() + '@qq.com' });
    expect(stranger).toEqual(known);
    expect(mailsFor(player.email)).toHaveLength(before + 1);
    const code = mailsFor(player.email).at(-1)!.code;
    expect(code).toMatch(/^\d{6}$/);
    const next = 'Player-Web-Password-2';
    const wrong = await emailAuthRequest('reset-password', { email: player.email, code: code === '000000' ? '111111' : '000000', password: next }).catch(value => value);
    expect(wrong).toBeInstanceOf(ApiError);
    expect(await emailAuthRequest('reset-password', { email: player.email, code, password: next })).toEqual({ reset: true });
    const reused = await emailAuthRequest('reset-password', { email: player.email, code, password: 'Player-Web-Password-3' }).catch(value => value);
    expect(reused).toBeInstanceOf(ApiError);
    // 旧会话在重置时被撤销。
    browser.use();
    expect(((await emailAuthRequest('session').catch(value => value)) as ApiError).status).toBe(401);
    const old = await emailAuthRequest('login', { email: player.email, password: player.password }).catch(value => value);
    expect(old).toBeInstanceOf(ApiError);
    createBrowser(origin).use();
    expect((await emailAuthRequest<BrowserSession>('login', { email: player.email, password: next })).account_id).toBe(player.account_id);
  }, 120_000);
  test('注册必须带一种身份；好友码选填，不认识的好友码整个注册失败，没有好友码时玩家端不发送该字段', async () => {
    const browser = createBrowser(origin);
    browser.use();
    const email = `identity${Date.now()}@qq.com`;
    await emailAuthRequest('email-code', { email });
    const code = client.mails.findLast(mail => mail.email === email)!.code;
    const base = { email, password: 'Player-Web-Password-1', code, consent: { terms: true, privacy: true, adult: true, version: client.emailAuth.legalVersion } };
    const missing = await emailAuthRequest('register', base).catch(value => value);
    expect((missing as ApiError).code).toBe('registration_identity_required');
    const stranger = await emailAuthRequest('register', { ...base, xiaohongshu_id: '912345678', friend_code: 'abcdef123456' }).catch(value => value);
    expect((stranger as ApiError).code).toBe('invalid_friend_code');
    const malformed = await emailAuthRequest('register', { ...base, xiaohongshu_id: '912345678', friend_code: '!!' }).catch(value => value);
    expect((malformed as ApiError).code).toBe('invalid_friend_code');
    expect(Object.keys(registrationBody({ email, password: 'x', code, identityMode: 'invitation', identity: ' AB12-CD34 ', legalVersion: 'v' }))).not.toContain('friend_code');
  });
});

describe('登录、会话恢复与退出', () => {
  test('注册后登录态建立，Cookie 路径为 /webapp2/，读写带 CSRF', async () => {
    const browser = createBrowser(origin);
    const session = await register(browser, 'alice');
    expect(browser.cookieNames()).toEqual(['__Secure-xyuno_session']);
    const { api, capabilities, loaded } = await open(session);
    expect(capabilities).toBeTruthy();
    expect(api.business!.account.account_id).toBe(session.account_id);
    expect(loaded.state.sessions).toEqual([]);
    const work = await api.business!.write('/works', 'POST', character('登录写入'));
    expect(work.id).toBeTruthy();
    // 没有 CSRF 的写入被拒（直接发请求，绕过 GatewayApi 的头部）。
    const bare = await fetch('/webapp2/api/v1/works', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(character('无 CSRF')) });
    expect(bare.status).toBe(403);
    expect((await bare.json() as { error: { code: string } }).error.code).toBe('csrf_required');
  }, 60_000);

  test('刷新页面后凭 Cookie 恢复会话，账号与数据不变', async () => {
    const browser = createBrowser(origin);
    const session = await register(browser, 'restore');
    const first = await open(session);
    const work = await first.api.business!.write('/works', 'POST', character('刷新前创建'));
    // 刷新：内存里的登录态丢失，只剩 Cookie。
    clearBrowserSession();
    const restored = await emailAuthRequest<BrowserSession>('session');
    expect(restored.account_id).toBe(session.account_id);
    expect(restored.csrf_token).toBeTruthy();
    const second = await open(restored);
    expect(second.api.business!.account.account_id).toBe(session.account_id);
    expect((await second.api.business!.read('/works/' + work.id)).name).toBe('刷新前创建');
    expect(second.loaded.state.roles.some(role => role.name === '刷新前创建')).toBe(true);
  }, 60_000);

  test('退出后会话失效，旧 Cookie 重放被拒', async () => {
    const browser = createBrowser(origin);
    const session = await register(browser, 'logout');
    const { api } = await open(session);
    const saved = new Map(browser.jar);
    await emailAuthRequest('logout', {});
    expect(browser.cookieNames()).toEqual([]);
    const after = await emailAuthRequest('session').catch(value => value);
    expect((after as ApiError).status).toBe(401);
    expect((after as ApiError).code).toBe('session_expired');
    // 旧 Cookie 重放：服务端已吊销。
    for (const [name, value] of saved) browser.jar.set(name, value);
    const replay = await emailAuthRequest('session').catch(value => value);
    expect((replay as ApiError).code).toBe('session_expired');
    const read = await api.request('/api/v1/me').catch(value => value);
    expect((read as ApiError).status).toBe(401);
    // session_expired 触发玩家端的吊销事件，store 据此回到未登录状态。
    expect(events.some(event => event.type === 'xyuno-session-revoked')).toBe(true);
  }, 60_000);

  test('登录：错误密码被拒，正确密码得到新会话；同浏览器换发使旧令牌失效，不同浏览器并存', async () => {
    const first = createBrowser(origin);
    const account = await register(first, 'login');
    const wrong = await emailAuthRequest('login', { email: account.email, password: 'Wrong-Password-1' }).catch(value => value);
    expect((wrong as ApiError).code).toBe('invalid_credentials');
    const firstCookie = new Map(first.jar);
    const relogin = await emailAuthRequest<BrowserSession>('login', { email: account.email, password: account.password });
    expect(relogin.account_id).toBe(account.account_id);
    // 同一浏览器再次登录：换发 Cookie，旧令牌被撤销（决定 2：保留 v1 现规则）。
    const other = createBrowser(origin);
    other.use();
    for (const [name, value] of firstCookie) other.jar.set(name, value);
    const stale = await emailAuthRequest('session').catch(value => value);
    expect((stale as ApiError).code).toBe('session_expired');
    // 另一浏览器登录同一账号：两个会话同时在线，互不踢下线。
    const second = createBrowser(origin);
    second.use();
    const parallel = await emailAuthRequest<BrowserSession>('login', { email: account.email, password: account.password });
    first.use();
    expect((await emailAuthRequest<BrowserSession>('session')).account_id).toBe(account.account_id);
    second.use();
    expect((await emailAuthRequest<BrowserSession>('session')).account_id).toBe(parallel.account_id);
  }, 60_000);

  test('持 SK 的用户经 auth/exchange 换取会话', async () => {
    const browser = createBrowser(origin);
    const account = await register(browser, 'exchange');
    const sk = [...client.allocations.values()].at(-1)!.issued_sk;
    const other = createBrowser(origin);
    other.use();
    const session = await emailAuthRequest<BrowserSession>('exchange', { sk });
    expect(session.account_id).toBe(account.account_id);
    expect(JSON.stringify(session)).not.toContain('sk-');
    const invalid = await emailAuthRequest('exchange', { sk: 'not-a-valid-key' }).catch(value => value);
    expect((invalid as ApiError).code).toBe('invalid_api_key');
  }, 60_000);
});

describe('未登录与跨账号', () => {
  test('未登录访问受保护接口返回 401，玩家端不会携带旧登录的 CSRF', async () => {
    const browser = createBrowser(origin);
    browser.use();
    for (const path of ['/webapp2/api/v1/me', '/webapp2/api/v1/works', '/webapp2/api/v1/conversations', '/webapp2/api/v1/social/inbox']) {
      const response = await fetch(path);
      expect(response.status).toBe(401);
    }
    const write = await fetch('/webapp2/api/v1/works', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(character('未登录')) });
    expect(write.status).toBe(401);
    // 没有安装登录态时，GatewayApi 直接拒绝，不发请求。
    clearBrowserSession();
    const before = browser.requests.length;
    const blocked = await new GatewayApi('session:none:none').request('/api/v1/me').catch(value => value);
    expect(blocked).toBeInstanceOf(Error);
    expect(browser.requests.length).toBe(before);
  });

  test('跨 Origin 的写请求被拒绝', async () => {
    const browser = createBrowser(origin);
    const session = await register(browser, 'origin');
    await open(session);
    const response = await fetch(origin + '/api/v1/works', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID(), Origin: 'https://other.invalid', 'X-CSRF-Token': session.csrf_token, Cookie: [...browser.jar].map(([n, v]) => n + '=' + v).join('; ') },
      body: JSON.stringify(character('跨站')),
    });
    expect(response.status).toBe(403);
    expect((await response.json() as { error: { code: string } }).error.code).toBe('origin_not_allowed');
  }, 60_000);

  test('账号 B 读写账号 A 的作品、任务与请求结果，均被拒绝', async () => {
    const browserA = createBrowser(origin), browserB = createBrowser(origin);
    const a = await register(browserA, 'owner');
    const b = await register(browserB, 'intruder');
    browserA.use();
    const opened = await open(a);
    const work = await opened.api.business!.write('/works', 'POST', character('A 的作品'));
    const requestKey = crypto.randomUUID();
    await opened.api.business!.write('/works', 'POST', character('A 的第二个作品'), requestKey);

    browserB.use();
    const intruder = await open(b);
    const denied = async (run: () => Promise<unknown>) => {
      const error = await run().then(() => undefined, value => value as ApiError);
      expect(error).toBeInstanceOf(ApiError);
      expect([403, 404]).toContain(error!.status);
      return error!;
    };
    const read = await denied(() => intruder.api.business!.read('/works/' + work.id));
    await denied(() => intruder.api.business!.write('/works/' + work.id, 'PATCH', { revision: work.revision, name: '被篡改' }));
    await denied(() => intruder.api.business!.write('/works/' + work.id, 'DELETE', { revision: work.revision }));
    await denied(() => intruder.api.business!.read('/tasks/task_not_mine'));
    await denied(() => intruder.api.business!.read('/requests/' + requestKey));
    await denied(() => intruder.api.business!.read('/conversations/conv_not_mine'));
    // 不存在与无权访问的响应一致，不泄露存在性。
    const missing = await denied(() => intruder.api.business!.read('/works/work_00000000-0000-0000-0000-000000000000'));
    expect(read.code).toBe(missing.code);
    expect(intruder.loaded.state.roles.some(role => role.name === 'A 的作品')).toBe(false);

    // A 的作品没有被改动。
    browserA.use();
    clearBrowserSession();
    const restored = await open(await emailAuthRequest<BrowserSession>('session'));
    const mine = await restored.api.business!.read('/works/' + work.id);
    expect(mine.name).toBe('A 的作品');
    expect(mine.revision).toBe(work.revision);
  }, 90_000);
});
