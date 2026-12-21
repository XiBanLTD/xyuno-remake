// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AdminAccountActions } from '@/live/domains/accounts/admin-account-actions';
import { adminTargets, selectAdminTarget } from '@/live/infra/target';

type Call = { url: string; method: string; body?: Record<string, unknown> };
let host: HTMLDivElement, root: Root, calls: Call[], reply: (call: Call) => Response | Promise<Response>;
const user = { id: 'ops', name: '运营', username: 'ops', role: 'dealer', revision: 3, disabled: false };
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  selectAdminTarget({ ...adminTargets.find(target => target.version === 'v1')!, configured: true });
  calls = [];
  reply = call => call.url.endsWith('/sessions') ? Response.json({ items: [{ id: 's1', login_method: 'password', created_at: '2026-12-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z', revoked_at: null }] }) : Response.json(user);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const call = { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call); return reply(call);
  }));
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const render = (props: Partial<Parameters<typeof AdminAccountActions>[0]> = {}) => act(async () => root.render(
  <AdminAccountActions token="t" user={user} actorId="root" onChanged={vi.fn()} onState={vi.fn()} {...props} />));

test('改用户名带 revision 用 PATCH；需要重新验证时显示验证并保留输入', async () => {
  const onState = vi.fn();
  await render({ onState });
  expect(host.textContent).toContain('密码');
  expect(host.textContent).toContain('代理商与权益');
  const input = host.querySelector<HTMLInputElement>('section input')!;
  await type(input, ' Ops2 ');
  expect(onState).toHaveBeenLastCalledWith({ dirty: true, busy: false });
  reply = call => call.method === 'PATCH' ? Response.json({ error: { code: 'reauth_required', message: '请重新认证后再操作。' } }, { status: 403 }) : Response.json(user);
  await click('保存');
  expect(calls.find(call => call.method === 'PATCH')).toMatchObject({ url: '/api/v1/admin-users/ops', body: { username: 'ops2', revision: 3 } });
  expect(host.querySelector('input[aria-label="当前身份凭据"]')).not.toBeNull();
  expect(input.value).toBe(' Ops2 ');
});

test('签发凭据结果未知时只核实原请求，不重新签发', async () => {
  await render();
  reply = call => call.url.endsWith('/password-setup') ? Response.json({ error: { message: '网关超时' } }, { status: 504 })
    : call.url.includes('/password-setup/') ? Response.json({ issued: true, consumed: false })
    : call.url.endsWith('/sessions') ? Response.json({ items: [] }) : Response.json(user);
  await click('签发密码设置凭据'); await click('确认');
  const issued = calls.filter(call => call.url.endsWith('/password-setup'));
  expect(issued).toHaveLength(1);
  expect(button('签发密码设置凭据').closest('fieldset')!.disabled).toBe(true);
  await click('核实操作结果');
  expect(calls.at(-1)!.url).toBe('/api/v1/admin-users/ops/password-setup/' + issued[0].body!.request_id);
  expect(host.textContent).toContain('明文无法再次显示');
  expect(calls.filter(call => call.url.endsWith('/password-setup'))).toHaveLength(1);
});

test('其他超级管理员的账号只读', async () => {
  reply = call => call.url.endsWith('/sessions') ? Response.json({ items: [] }) : Response.json({ ...user, id: 'other-root', role: 'superadmin' });
  await render({ user: { ...user, id: 'other-root', role: 'superadmin' } });
  expect(host.textContent).toContain('只能由本人维护');
  expect(button('撤销全部会话').closest('fieldset')!.disabled).toBe(true);
});
