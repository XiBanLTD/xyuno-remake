// @vitest-environment jsdom
import './ui-controls';
import { chooseSelect } from './ui-controls';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { WorkOrdersPage } from '@/live/domains/workflows/orders';
import { LegacyWorkOrders, LegacyCreatorOrders, LegacyReportOrders } from '@/live/compat/v0/workflows';
import { adminTargets, selectAdminTarget } from '@/live/infra/target';
const session = vi.hoisted(() => ({ access: '', initial: {} as Record<string, string> }));
vi.mock('@/live/auth/session', () => ({ useAdmin: () => ({ token: 'filter-test', profile: { access: session.access } }) }));
vi.mock('@/live/infra/query', () => ({ useQuery: () => {
  const [query, setQuery] = useState(session.initial);
  return [query, (patch: Record<string, string | undefined>) => setQuery(previous => {
    const next = { ...previous };
    for (const [key, value] of Object.entries(patch)) { if (value === undefined) delete next[key]; else next[key] = value; }
    return next;
  })];
} }));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a>{children}</a> }));
let host: HTMLDivElement, root: Root;
let requests: string[];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  session.access = ''; session.initial = {}; requests = [];
  selectAdminTarget({ ...adminTargets[0], configured: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { requests.push(url); return Response.json({ items: [], can_manage: true }); }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); selectAdminTarget(adminTargets[1]); vi.unstubAllGlobals(); });
const controls = () => [...host.querySelectorAll<HTMLSelectElement>('select')];
const typeSelect = () => controls()[1];
const sourceSelect = () => controls()[2];
const values = (select: HTMLSelectElement) => [...select.options].map(option => option.value);
const latest = () => new URL(requests.at(-1)!, 'http://localhost');
async function choose(select: HTMLSelectElement, value: string) {
  await chooseSelect(select.parentElement!.querySelector('[role="combobox"]')!, value);
}
test('v0 all three types filter real requests and publication remains available under review', async () => {
  await act(async () => root.render(<LegacyWorkOrders />));
  expect(values(typeSelect())).toEqual(['', 'review', 'creator', 'report']);
  expect(values(sourceSelect())).toEqual(['', 'publication', 'creator', 'report']);
  for (const [domain, source] of [['review', 'publication'], ['creator', 'creator'], ['report', 'report']]) {
    await choose(typeSelect(), domain);
    expect(latest().pathname).toBe('/business-targets/v0/product/work-orders');
    expect(latest().searchParams.get('domain')).toBe(domain);
    expect(latest().searchParams.has('source')).toBe(false);
    expect(values(sourceSelect())).toEqual(['', source]);
    await choose(sourceSelect(), source);
    expect(latest().searchParams.get('source')).toBe(source);
  }
});
test.each(['publication', 'creator', 'report'])('fixed %s scope overrides URL filters and locks controls', async source => {
  session.initial = { domain: 'support', source: 'support' };
  await act(async () => root.render(<WorkOrdersPage fixedSource={source} allowedSources={['publication', 'creator', 'report']} />));
  const domain = source === 'publication' ? 'review' : source;
  expect(values(typeSelect())).toEqual(['', domain]);
  expect(typeSelect().value).toBe(domain); expect(sourceSelect().value).toBe(source);
  expect(typeSelect().disabled).toBe(true); expect(sourceSelect().disabled).toBe(true);
  expect(values(sourceSelect())).toEqual(['', source]);
  expect(latest().searchParams.get('domain')).toBe(domain); expect(latest().searchParams.get('source')).toBe(source);
});
test('restricted v0 reviewers retain publication scope without flow configuration', async () => {
  session.access = 'review_tickets';
  await act(async () => root.render(<LegacyWorkOrders />));
  expect(typeSelect().selectedOptions[0].textContent).toBe('内容审核');
  expect(typeSelect().disabled).toBe(true); expect(sourceSelect().disabled).toBe(true);
  expect(latest().searchParams.get('source')).toBe('publication');
  expect(host.textContent).not.toContain('查看流程配置');
});
test.each([['creator', LegacyCreatorOrders], ['report', LegacyReportOrders]] as const)('legacy %s shortcut retains scope', async (source, Page) => {
  await act(async () => root.render(<Page />));
  expect(typeSelect().value).toBe(source); expect(sourceSelect().value).toBe(source);
  expect(typeSelect().disabled).toBe(true); expect(latest().searchParams.get('source')).toBe(source);
});
test('v1 retains all domains and review sources without v0 routing', async () => {
  selectAdminTarget(adminTargets[1]);
  await act(async () => root.render(<WorkOrdersPage />));
  expect(values(typeSelect())).toEqual(['', 'review', 'creator', 'report', 'support', 'credit_grant']);
  expect(values(sourceSelect())).toEqual(['', 'generation', 'publication', 'creator', 'report', 'support', 'credit_grant']);
  await choose(typeSelect(), 'review');
  expect(values(sourceSelect())).toEqual(['', 'generation', 'publication']);
  await choose(sourceSelect(), 'generation');
  expect(latest().pathname).toBe('/admin/v1/product/work-orders');
  expect(latest().searchParams.get('source')).toBe('generation');
  expect(requests.every(url => url.startsWith('/admin/v1/'))).toBe(true);
});

test('v1 非历史队列不向请求传递隐藏操作日期', async () => {
  selectAdminTarget(adminTargets[1]);
  session.initial = { queue: 'mine', activity_date: '2026-12-14' };
  await act(async () => root.render(<WorkOrdersPage />));
  expect(latest().searchParams.has('activity_date')).toBe(false);
});
