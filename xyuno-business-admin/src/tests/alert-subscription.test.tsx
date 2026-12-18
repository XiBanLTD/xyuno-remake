// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AlertNotices, AlertSubscriptionDialog, mayFollowAlerts } from '@/live/domains/security-audit/alert-subscription';
import { adminTargets, selectAdminTarget } from '@/live/infra/target';
import { invalidateReadSnapshots } from '@xinyuzhou/admin-ui';
vi.mock('@tanstack/react-router', () => import('./router-search-store'));
vi.mock('@/live/auth/session', () => ({ useAdmin: () => ({ token: 'alert-test', profile: { role: 'superadmin' } }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

type Call = { url: string; method: string; body?: Record<string, unknown> };
let host: HTMLDivElement, root: Root, calls: Call[];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  selectAdminTarget({ ...adminTargets.find(target => target.version === 'v1')!, configured: true });
  invalidateReadSnapshots();
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith('/alert-subscription') && init.method === 'POST') return Response.json({ kinds: ['guardrail_bypass'], levels: ['R4'], defaulted: false });
    if (url.endsWith('/alert-subscription')) return Response.json({ kinds: ['r4_exposure', 'guardrail_bypass', 'guardrail_unavailable'], levels: ['R4'], defaulted: true });
    return Response.json({ ok: true });
  }));
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

test('只有可复核风险的身份接收告警', () => {
  expect(mayFollowAlerts({ role: 'superadmin' })).toBe(true);
  expect(mayFollowAlerts({ role: 'dealer' })).toBe(false);
});

test('订阅默认 R4，修改后才可保存并提交所选类别与等级', async () => {
  const close = vi.fn();
  await act(async () => root.render(<AlertSubscriptionDialog close={close} />));
  expect(document.body.textContent).toContain('当前为默认设置');
  const save = () => [...document.querySelectorAll('button')].find(button => button.textContent === '保存订阅')!;
  expect(save().disabled).toBe(true);
  const boxes = [...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
  await act(async () => boxes[0].click());
  await act(async () => boxes[2].click());
  await act(async () => save().click());
  expect(calls.find(call => call.method === 'POST')!.body).toEqual({ kinds: ['guardrail_bypass'], levels: ['R4'] });
  expect(close).toHaveBeenCalled();
});

test('告警标为已读以最新一条的时间为界', async () => {
  const refresh = vi.fn();
  const data = { unread_count: 2, items: [
    { id: 'a', kind: 'r4_exposure', level: 'R4', status: 'open', tenant_id: 't', count: 3, last_at: '2026-12-18 01:02:03.456789+00', read: false },
    { id: 'b', kind: 'guardrail_bypass', level: 'R4', status: 'claimed', tenant_id: 't', count: 1, last_at: '2026-12-17 01:00:00+00', read: true },
  ] };
  await act(async () => root.render(<AlertNotices resource={{ data, refresh }} />));
  expect(host.querySelectorAll('[aria-label="未读"]')).toHaveLength(1);
  expect(host.textContent).toContain('严重事件已曝光 · R4');
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '告警标为已读')!.click());
  expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { before: '2026-12-18 01:02:03.456789+00' } });
  expect(calls.at(-1)!.url).toContain('/security-audit/alert-notices/read');
  expect(refresh).toHaveBeenCalled();
});
