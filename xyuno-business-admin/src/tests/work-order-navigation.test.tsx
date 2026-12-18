// @vitest-environment jsdom
import './ui-controls';
import { act, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() } }));
import { WorkOrdersPage } from '@/live/domains/workflows/orders';
import { adminTargets, selectAdminTarget } from '@/live/infra/target';

const session = vi.hoisted(() => ({ query: {} as Record<string, string>, listeners: new Set<() => void>() }));
vi.mock('@/live/auth/session', () => ({ useAdmin: () => ({ token: 'nav-test', profile: { access: '' } }) }));
// One shared URL query for every hook instance, like the real router search.
vi.mock('@/live/infra/query', () => ({ useQuery: () => {
  const query = useSyncExternalStore(listener => { session.listeners.add(listener); return () => { session.listeners.delete(listener); }; }, () => session.query);
  return [query, (patch: Record<string, string | undefined>) => {
    const next = { ...session.query };
    for (const [key, value] of Object.entries(patch)) { if (value === undefined) delete next[key]; else next[key] = value; }
    session.query = next; session.listeners.forEach(listener => listener());
  }];
} }));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a>{children}</a> }));

const orders = ['o1', 'o2', 'o3'].map(id => ({ id, source: 'publication', domain: 'review', state: 'assigned', display_title: '作品 ' + id }));
let host: HTMLDivElement, root: Root, requests: URL[], detailState: string;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  session.query = {}; requests = []; detailState = 'assigned';
  const v1 = adminTargets.find(target => target.version === 'v1')!;
  selectAdminTarget({ ...v1, configured: true });
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, 'http://localhost'); requests.push(url);
    const id = url.pathname.split('/work-orders/')[1];
    if (id) return Response.json({ id, source: 'publication', domain: 'review', state: detailState, display_title: '作品 ' + id, history: [] });
    if (url.searchParams.get('queue') === 'mine') return Response.json({ items: [{ id: session.query.record }, { id: 'o9' }] });
    return Response.json({ items: orders, can_manage: true });
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); selectAdminTarget(adminTargets[1]); vi.unstubAllGlobals(); });
const key = (value: string, target: EventTarget = document.body) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true })); });
const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent === text);

test('J/K 只在当前页相邻工单间切换，Esc 返回列表并把焦点放回最后查看的工单', async () => {
  await act(async () => root.render(<WorkOrdersPage />));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-order-id="o2"]')!.click());
  expect(session.query.record).toBe('o2');
  expect(button('上一条')?.disabled).toBe(false);
  await key('j');
  expect(session.query.record).toBe('o3');
  expect(button('下一条')?.disabled).toBe(true);
  await key('j');
  expect(session.query.record).toBe('o3');
  await key('k');
  expect(session.query.record).toBe('o2');
  const input = document.body.appendChild(document.createElement('input'));
  input.focus();
  await key('j', input);
  expect(session.query.record).toBe('o2');
  input.remove();
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  await key('j'); await key('Escape');
  expect(session.query.record).toBe('o2');
  dialog.remove();
  await key('Escape');
  expect(session.query.record).toBeUndefined();
  expect(document.activeElement).toBe(host.querySelector('[data-order-id="o2"]'));
});

test('宽屏默认并排显示当前页队列，可收起', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  session.query = { record: 'o1' };
  await act(async () => root.render(<WorkOrdersPage />));
  const queue = host.querySelector('nav[aria-label="当前页工单"]')!;
  expect(queue.querySelectorAll('button')).toHaveLength(3);
  expect(queue.querySelector('[aria-current="true"]')?.textContent).toContain('作品 o1');
  await act(async () => button('收起队列')!.click());
  expect(host.querySelector('nav[aria-label="当前页工单"]')).toBeNull();
  await act(async () => button('并排显示队列')!.click());
  expect(host.querySelector('nav[aria-label="当前页工单"]')).not.toBeNull();
});

test('下一条我的待办不带进度与结论筛选，并跳过当前工单', async () => {
  detailState = 'completed';
  session.query = { record: 'o1', states: 'completed', conclusions: 'approved', domain: 'review' };
  await act(async () => root.render(<WorkOrdersPage />));
  await act(async () => button('下一条我的待办')!.click());
  const mine = requests.find(url => url.searchParams.get('queue') === 'mine')!;
  expect(mine.searchParams.has('states')).toBe(false);
  expect(mine.searchParams.has('conclusions')).toBe(false);
  expect(mine.searchParams.get('domain')).toBe('review');
  expect(mine.searchParams.get('limit')).toBe('2');
  expect(session.query.record).toBe('o9');
});

test('结果待核实显示进度与核实入口，不显示为完成', async () => {
  detailState = 'unknown';
  session.query = { record: 'o1' };
  await act(async () => root.render(<WorkOrdersPage />));
  const progress = host.querySelector('ol[aria-label="工单进度"]')!;
  expect(progress.querySelector('[aria-current="step"]')?.getAttribute('aria-label')).toBe('执行：结果待核实');
  expect(progress.querySelector('[aria-label="完成：未开始"]')).not.toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toContain('核实前不要按成功继续处理');
});

test('处理时限只对未结工单显示剩余或超时', async () => {
  const { dueText } = await import('@/live/domains/workflows/orders');
  const now = Date.parse('2026-12-18T00:00:00Z');
  expect(dueText({ state: 'assigned', due_at: '2026-12-18T03:30:00Z' }, now)).toEqual({ overdue: false, label: '剩余 3 小时' });
  expect(dueText({ state: 'available', due_at: '2026-12-16T22:00:00Z' }, now)).toEqual({ overdue: true, label: '已超时 1 天 2 小时' });
  expect(dueText({ state: 'assigned', due_at: '2026-12-18T00:20:00Z' }, now)).toEqual({ overdue: false, label: '剩余 20 分钟' });
  expect(dueText({ state: 'completed', due_at: '2026-12-16T22:00:00Z' }, now)).toBeUndefined();
  expect(dueText({ state: 'assigned', due_at: null }, now)).toBeUndefined();
});
