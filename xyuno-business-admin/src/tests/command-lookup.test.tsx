// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Command, CommandList } from '@/components/ui/command';
import { CommandLookup } from '@/app/command-lookup';
import { adminTargets, selectAdminTarget } from '@/live/infra/target';
const nav = vi.hoisted(() => ({ calls: [] as unknown[], profile: { role: 'superadmin', access: '' } as Record<string, string> }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => (options: unknown) => { nav.calls.push(options); } }));
vi.mock('@/live/auth/session', () => ({ useAdmin: () => ({ token: 'lookup-test', profile: nav.profile }) }));

const order = '0b8f6c1e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
let host: HTMLDivElement, urls: string[];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Element.prototype.scrollIntoView ??= () => undefined;
  selectAdminTarget({ ...adminTargets.find(target => target.version === 'v1')!, configured: true });
  nav.calls = []; nav.profile = { role: 'superadmin', access: '' }; urls = [];
  host = document.body.appendChild(document.createElement('div'));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    if (url.endsWith('/work-orders/' + order)) return Response.json({ id: order, display_title: '待审作品', source: 'publication' });
    if (url.includes('/accounts/acc_known/summary')) return Response.json({ id: 'acc_known', name: '小李', tenant_id: 'tenant-a' });
    if (url.includes('/accounts/')) return Response.json({ code: 'not_found', message: '账号不存在或无权访问。' }, { status: 404 });
    if (url.endsWith('/product/prices')) return Response.json({ routes: [{ model: 'qwen-max' }], items: [] });
    return Response.json({}, { status: 404 });
  }));
});
afterEach(() => { host.remove(); vi.unstubAllGlobals(); });
async function search(query: string) {
  const close = vi.fn();
  const root = createRoot(host);
  await act(async () => root.render(<Command shouldFilter={false}><CommandList><CommandLookup query={query} close={close} /></CommandList></Command>));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  return { close, root, items: () => [...host.querySelectorAll('[cmdk-item]')].map(item => item.textContent) };
}

test('工单编号经工单详情接口精确查找，选择后跳转并关闭', async () => {
  const { close, root, items } = await search(order);
  expect(items()).toContain('待审作品工单 · #0b8f6c1e');
  await act(async () => (host.querySelector('[cmdk-item][data-value^="lookup work_order"]') as HTMLElement).click());
  expect(nav.calls).toEqual([{ to: '/$module', params: { module: 'work-orders' }, search: { record: order } }]);
  expect(close).toHaveBeenCalled();
  act(() => root.unmount());
});

test('账号不存在与无权限一样显示没有找到；受限客服身份不查账号', async () => {
  let { root, items } = await search('acc_missing');
  expect(items()).toContain('没有找到可查看的记录');
  act(() => root.unmount());
  ({ root, items } = await search('acc_known'));
  expect(items().some(text => text?.startsWith('小李'))).toBe(true);
  act(() => root.unmount());
  nav.profile = { role: 'admin', access: 'review_tickets' };
  urls = [];
  ({ root } = await search('acc_known'));
  expect(urls).toEqual([]);
  act(() => root.unmount());
});

test('公开模型只对超级管理员按已知模型匹配', async () => {
  let { root, items } = await search('qwen-max');
  expect(items()).toContain('qwen-max公开模型');
  act(() => root.unmount());
  ({ root, items } = await search('unknown-model'));
  expect(items()).toContain('没有找到可查看的记录');
  act(() => root.unmount());
  nav.profile = { role: 'admin', access: '' };
  urls = [];
  ({ root } = await search('qwen-max'));
  expect(urls).toEqual([]);
  act(() => root.unmount());
});
