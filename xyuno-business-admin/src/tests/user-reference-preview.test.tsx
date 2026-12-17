// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { UserReference } from '@/live/domains/accounts/user-reference';
import { adminTargets, selectAdminTarget } from '@/live/infra/target';
vi.mock('@tanstack/react-router', () => import('./router-search-store'));
vi.mock('@/live/auth/session', () => ({ useAdmin: () => ({ token: 'preview-test', profile: { role: 'superadmin' } }) }));

let host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  selectAdminTarget({ ...adminTargets.find(target => target.version === 'v1')!, configured: true });
  host = document.body.appendChild(document.createElement('div'));
});
afterEach(() => { host.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

test('聚焦账号链接后读取轻量摘要，失败可重试，同一账号不重复读取', async () => {
  let fail = true;
  const fetcher = vi.fn(async (_url: string) => fail ? Response.json({ code: 'unavailable', message: '暂不可用' }, { status: 503 })
    : Response.json({ id: 'acc_1', tenant_id: 'tenant-a', name: '小李', product_status: 'suspended', is_beta: true, registration_source: 'invitation', created_at: '2026-12-01T00:00:00Z', last_active_at: null }));
  vi.stubGlobal('fetch', fetcher);
  const root = createRoot(host);
  await act(async () => root.render(<UserReference id="acc_1" canOpen />));
  await act(async () => host.querySelector('a')!.focus());
  await wait(600);
  expect(fetcher.mock.calls[0][0]).toContain('/product/accounts/acc_1/summary');
  expect(document.body.textContent).toContain('暂时无法读取账号摘要');
  fail = false;
  await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === '重试')!.click());
  await wait(10);
  const card = document.querySelector('[aria-label="账号摘要"]')!;
  expect(card.textContent).toContain('小李');
  expect(card.textContent).toContain('已停用 · 内测');
  expect(card.textContent).toContain('邀请码');
  expect(card.textContent).toContain('暂无记录');
  expect(fetcher).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
});

test('不可打开或缺少编号时只显示文字，不读取摘要', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const root = createRoot(host);
  await act(async () => root.render(<><UserReference id="acc_2" canOpen={false} /><UserReference id="" canOpen /></>));
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toContain('无关联用户');
  expect(fetcher).not.toHaveBeenCalled();
  act(() => root.unmount());
});
