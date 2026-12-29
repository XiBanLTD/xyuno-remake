import { afterEach, describe, expect, test } from 'bun:test';
import { ApiError, GatewayApi } from '../../packages/web-shared/src/services/api';
import { BusinessWorkspace } from '../../packages/web-shared/src/services/business';
import { clearBrowserSession, installBrowserSession } from '../../packages/web-shared/src/services/browser-session';

type Call = { url: string; init: RequestInit };
const originalFetch = globalThis.fetch;
let calls: Call[] = [];

function respond(body: unknown, status = 200) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

function signIn() {
  return installBrowserSession({ account_id: 'acct_1', csrf_token: 'csrf-1' });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  calls = [];
  clearBrowserSession();
});

describe('BusinessWorkspace 请求路径', () => {
  // 设备层删除后，会话、画像和辅助生成都走 /api/v1 的服务端接口，没有本地分流。
  test.each([
    ['GET', '/conversations?view=directory', undefined],
    ['GET', '/conversations/conv_1/messages?limit=20', undefined],
    ['GET', '/profile', undefined],
    ['POST', '/conversations', { work_id: 'w1' }],
    ['PATCH', '/profile', { revision: 1 }],
    ['POST', '/assist/reply-hints', { text: 'hi', configuration_id: 'c' }],
  ] as const)('%s %s 发往 /webapp2/api/v1', async (method, path, body) => {
    respond({ items: [] });
    const workspace = new BusinessWorkspace(new GatewayApi(signIn()));
    if (method === 'GET') await workspace.read(path);
    else await workspace.write(path, method, body as Record<string, unknown>);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/webapp2/api/v1' + path);
    expect(calls[0].init.method).toBe(method);
  });

  test('写请求带 CSRF 与 Idempotency-Key，不带 Authorization', async () => {
    respond({ id: 'conv_1' });
    const workspace = new BusinessWorkspace(new GatewayApi(signIn()));
    await workspace.write('/conversations', 'POST', { work_id: 'w1' });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe('csrf-1');
    expect(headers['Idempotency-Key']).toBeTruthy();
    expect(headers.Authorization).toBeUndefined();
    expect(calls[0].init.credentials).toBe('same-origin');
  });

  test('BusinessWorkspace 不再有设备会话入口', () => {
    const workspace = new BusinessWorkspace(new GatewayApi(signIn())) as unknown as Record<string, unknown>;
    expect(workspace.device).toBeUndefined();
    expect(workspace.local).toBeUndefined();
    expect(workspace.pendingDisplay).toBeUndefined();
  });
});

describe('GatewayApi', () => {
  test('相对路径映射到 /api/v1/platform，不再走 /gateway', async () => {
    respond({ data: [], default: '' });
    await new GatewayApi(signIn()).request('configurations');
    expect(calls[0].url).toBe('/webapp2/api/v1/platform/configurations');
  });

  test('只接受 /api/v1 与 /app2-api 路径', async () => {
    respond({});
    const api = new GatewayApi(signIn());
    for (const path of ['/gateway/v1/ws', '//evil.test/api/v1/x']) {
      const outcome = await api.request(path).catch(error => error);
      expect(outcome).toBeInstanceOf(ApiError);
      expect((outcome as ApiError).code).toBe('invalid_path');
    }
  });

  test('会话已切换后，旧登录的请求被拒绝', async () => {
    respond({});
    const api = new GatewayApi(signIn());
    signIn();
    const outcome = await api.request('/api/v1/me').catch(error => error);
    expect(outcome).toBeInstanceOf(Error);
    expect(calls).toHaveLength(0);
  });

  test('401 session_expired 触发会话吊销事件', async () => {
    respond({ error: { code: 'session_expired', message: '登录已失效' } }, 401);
    const events: string[] = [];
    (globalThis as any).window = { dispatchEvent: (event: Event) => events.push(event.type) };
    try {
      const api = new GatewayApi(signIn());
      const outcome = await api.request('/api/v1/me').catch(error => error);
      expect((outcome as ApiError).status).toBe(401);
      expect(events).toEqual(['xyuno-session-revoked']);
    } finally {
      delete (globalThis as any).window;
    }
  });
});
