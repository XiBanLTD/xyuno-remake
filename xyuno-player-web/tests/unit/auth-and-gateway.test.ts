import { afterEach, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { emailAuthRequest } from '../../packages/web-shared/src/services/email-auth';
import { registrationBody } from '../../apps/player-web/src/services/registration-body';
import viteConfig from '../../apps/player-web/vite.config';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete (globalThis as any).window;
  delete process.env.PLAYER_WEB_CLIENT_ORIGIN;
});

function stubFetch(body: unknown, status = 200) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return calls;
}

describe('registrationBody', () => {
  test('带一种身份与协议同意；没有好友码时不含 friend_code', () => {
    const body = registrationBody({ email: 'a@qq.com', password: 'p', code: '1234', identityMode: 'xiaohongshu_id', identity: ' 912345 ', legalVersion: 'v1' });
    expect(body).toEqual({ email: 'a@qq.com', password: 'p', code: '1234', xiaohongshu_id: '912345', consent: { terms: true, privacy: true, adult: true, version: 'v1' } });
    expect(JSON.stringify(registrationBody({ email: 'a', password: 'p', identityMode: 'invitation', identity: 'AB12', legalVersion: 'v1' }))).not.toContain('friend_code');
  });

  test('好友码选填：去空白、转小写后随注册一起提交，空串不提交', () => {
    const base = { email: 'a@qq.com', password: 'p', identityMode: 'xiaohongshu_id' as const, identity: '912345', legalVersion: 'v1' };
    expect(registrationBody({ ...base, friendCode: ' AB12cd34ef56 ' })).toMatchObject({ friend_code: 'ab12cd34ef56' });
    expect(registrationBody({ ...base, friendCode: '  ' })).not.toHaveProperty('friend_code');
  });
  test('免验证码环境不发送 code，邀请码走 invitation 字段', () => {
    const body = registrationBody({ email: 'a@qq.com', password: 'p', identityMode: 'invitation', identity: 'AB12-CD34', legalVersion: 'v1' });
    expect(body).not.toHaveProperty('code');
    expect(body).toMatchObject({ invitation: 'AB12-CD34' });
    expect(body).not.toHaveProperty('xiaohongshu_id');
  });
});

describe('emailAuthRequest', () => {
  test.each(['feedback', 'unknown'])('%s 不是 v1 的认证动作，不发请求', async action => {
    const calls = stubFetch({});
    (globalThis as any).window = { isSecureContext: true };
    const error = await emailAuthRequest(action, { email: 'a@qq.com' }).catch(value => value);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('invalid_path');
    expect(calls).toHaveLength(0);
  });

  test('找回密码是 v1 的认证动作：reset-code 要有 retry_after 与 message，reset-password 要有 reset: true', async () => {
    (globalThis as any).window = { isSecureContext: true };
    const sent = stubFetch({ accepted: true, retry_after: 60, message: '如果该邮箱已注册，验证码已发送。' });
    expect(await emailAuthRequest('reset-code', { email: 'a@qq.com' })).toMatchObject({ retry_after: 60 });
    expect(sent[0].url).toBe('/webapp2/api/v1/auth/reset-code');
    stubFetch({ accepted: true });
    expect(await emailAuthRequest('reset-code', { email: 'a@qq.com' }).catch(value => value)).toBeInstanceOf(ApiError);
    const reset = stubFetch({ reset: true });
    expect(await emailAuthRequest('reset-password', { email: 'a@qq.com', code: '123456', password: 'p' })).toEqual({ reset: true });
    expect(reset[0].url).toBe('/webapp2/api/v1/auth/reset-password');
    stubFetch({ ok: true });
    expect(await emailAuthRequest('reset-password', { email: 'a@qq.com', code: '123456', password: 'p' }).catch(value => value)).toBeInstanceOf(ApiError);
  });
  test('路径在 /webapp2/api/v1/auth 下，带 Cookie 凭据，登录响应必须含 account_id 与 csrf_token', async () => {
    const calls = stubFetch({ account_id: 'acct_1', csrf_token: 'csrf' });
    (globalThis as any).window = { isSecureContext: true };
    const session = await emailAuthRequest('login', { email: 'a@qq.com', password: 'p' });
    expect(session).toEqual({ account_id: 'acct_1', csrf_token: 'csrf' });
    expect(calls[0].url).toBe('/webapp2/api/v1/auth/login');
    expect(calls[0].init.credentials).toBe('same-origin');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();

    stubFetch({ account_id: 'acct_1' });
    const invalid = await emailAuthRequest('session').catch(value => value);
    expect((invalid as ApiError).code).toBe('auth_invalid_payload');
  });

  test('非安全上下文拒绝发送凭据', async () => {
    const calls = stubFetch({});
    (globalThis as any).window = { isSecureContext: false };
    const error = await emailAuthRequest('login', { email: 'a@qq.com', password: 'p' }).catch(value => value);
    expect((error as ApiError).code).toBe('https_required');
    expect(calls).toHaveLength(0);
  });

  test('GET session 返回 401 session_expired 时通知 App 恢复登录框', async () => {
    stubFetch({ error: { code: 'session_expired', message: '登录已失效', expired_cookie: true } }, 401);
    const events: CustomEvent[] = [];
    (globalThis as any).window = { isSecureContext: true, dispatchEvent: (event: CustomEvent) => events.push(event) };
    const error = await emailAuthRequest('session').catch(value => value);
    expect((error as ApiError).status).toBe(401);
    expect(events.map(event => [event.type, event.detail])).toEqual([['xyuno-session-restore-expired', true]]);
  });
});

describe('开发服务器转发（网关）', () => {
  const config = viteConfig as unknown as (env: { command: string; mode: string }) => any;

  test('serve：/webapp2 前缀去掉后转给 Client，WebSocket 同规则，不改 Origin', () => {
    process.env.PLAYER_WEB_CLIENT_ORIGIN = 'http://127.0.0.1:18185';
    const result = config({ command: 'serve', mode: 'development' });
    expect(result.base).toBe('/webapp2/');
    expect(result.server.port).toBe(18083);
    const proxy = result.server.proxy;
    expect(Object.keys(proxy).sort()).toEqual(['/local-private-assets', '/webapp2/api/v1', '/webapp2/app2-api/health']);
    expect(proxy['/webapp2/api/v1'].ws).toBe(true);
    expect(proxy['/webapp2/api/v1'].rewrite('/webapp2/api/v1/social/ws?x=1')).toBe('/api/v1/social/ws?x=1');
    expect(proxy['/webapp2/app2-api/health'].rewrite('/webapp2/app2-api/health')).toBe('/app2-api/health');
    for (const rule of Object.values<any>(proxy)) {
      expect(rule.target).toBe('http://127.0.0.1:18185');
      expect(rule.changeOrigin).toBeUndefined();
    }
  });

  test('serve 没有 PLAYER_WEB_CLIENT_ORIGIN 时明确报错，不写死地址', () => {
    expect(() => config({ command: 'serve', mode: 'development' })).toThrow('PLAYER_WEB_CLIENT_ORIGIN');
  });

  test('build：相对基础路径，不需要 Client 地址', () => {
    const result = config({ command: 'build', mode: 'production' });
    expect(result.base).toBe('./');
    expect(result.server.proxy).toBeUndefined();
  });
});
