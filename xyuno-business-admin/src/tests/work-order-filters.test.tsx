// @vitest-environment jsdom
import './ui-controls';
import { chooseSelect } from './ui-controls';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { toast } from 'sonner';
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));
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
// Queue counts load beside the list; filter assertions read the list request.
const latest = () => new URL(requests.filter(url => !url.includes('/work-orders/counts')).at(-1)!, 'http://localhost');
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
  expect(values(typeSelect())).toEqual(['', 'review', 'creator', 'report', 'support', 'credit_grant', 'payment_review', 'notice_grant', 'creator_settlement']);
  expect(values(sourceSelect())).toEqual(['', 'generation', 'publication', 'creator', 'report', 'support', 'credit_grant', 'payment_review', 'notice_grant', 'creator_settlement']);
  await choose(typeSelect(), 'review');
  expect(values(sourceSelect())).toEqual(['', 'generation', 'publication']);
  await choose(sourceSelect(), 'generation');
  expect(latest().pathname).toBe('/api/v1/product/work-orders');
  expect(latest().searchParams.get('source')).toBe('generation');
  expect(requests.every(url => url.startsWith('/api/v1/'))).toBe(true);
});

test('v1 非历史队列不向请求传递隐藏操作日期', async () => {
  selectAdminTarget(adminTargets[1]);
  session.initial = { queue: 'mine', activity_date: '2026-12-14' };
  await act(async () => root.render(<WorkOrdersPage />));
  expect(latest().searchParams.has('activity_date')).toBe(false);
});

test('long order titles keep source in an independent visible row', async () => {
  const title = '很长的工单标题'.repeat(20);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [{ id: 'order-long-title', display_title: title, source: 'report', state: 'assigned' }], can_manage: true })));
  await act(async () => root.render(<WorkOrdersPage />));
  const button = [...host.querySelectorAll('button')].find(item => item.textContent?.includes(title))!;
  expect(button).toBeTruthy();
  const heading = button.firstElementChild!;
  expect(heading.textContent).toBe(title);
  expect(heading.textContent).not.toContain('举报处理');
  expect(button.textContent).toContain('举报处理');
  expect(button.querySelector('[title="order-long-title"]')?.textContent).toBe('#order-long-title');
  expect(button.classList.contains('w-full')).toBe(true);
});

test('v1 history queue retains date across filters and refresh, and clears it on leaving history', async () => {
  selectAdminTarget(adminTargets[1]);
  session.initial = { queue: 'handled', activity_date: '2026-12-14', tenant_id: 'tenant-a' };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { requests.push(url); return Response.json({ items: [], actor_tenant_id: null, can_manage: true }); }));
  await act(async () => root.render(<WorkOrdersPage />));
  const toolbar = host.querySelector('[aria-label="筛选与操作"]')!;
  const explanation = [...toolbar.querySelectorAll('p')].find(node => node.textContent?.includes('与工单提交时间无关'))!;
  expect(explanation).toBeTruthy();
  expect(toolbar.textContent?.match(/操作日期（北京时间）/g)).toHaveLength(1);
  expect(explanation.parentElement).toBe(toolbar);
  expect(toolbar.querySelector('[aria-label="租户 ID"]')).toBeTruthy();
  await choose(typeSelect(), 'review');
  await choose(sourceSelect(), 'publication');
  await choose(controls()[0], 'reviewed');
  expect(latest().searchParams.get('activity_date')).toBe('2026-12-14');
  expect(explanation.textContent).toContain('审核');
  const beforeRefresh = latest().search;
  await act(async () => (toolbar.querySelector('[aria-label="刷新"]') as HTMLButtonElement).click());
  expect(latest().search).toBe(beforeRefresh);
  expect(latest().searchParams.get('tenant_id')).toBe('tenant-a');
  expect(latest().searchParams.get('source')).toBe('publication');
  await choose(controls()[0], 'mine');
  expect(latest().searchParams.has('activity_date')).toBe(false);
  expect(toolbar.textContent).not.toContain('与工单提交时间无关');
  await choose(controls()[0], 'handled');
  expect(latest().searchParams.has('activity_date')).toBe(false);
  expect(toolbar.textContent?.match(/操作日期（北京时间）/g)).toHaveLength(1);
});

test.each([
  [{}, '当前队列没有工单'],
  [{ queue: 'mine', activity_date: '2026-12-14' }, '当前队列没有工单'],
  [{ states: 'assigned' }, '没有符合条件的工单'],
  [{ conclusions: 'approved' }, '没有符合条件的工单'],
  [{ tenant_id: 'tenant-a' }, '没有符合条件的工单'],
  [{ queue: 'handled', activity_date: '2026-12-14' }, '没有符合条件的工单'],
] as const)('empty state follows applied filters %j', async (query, title) => {
  selectAdminTarget(adminTargets[1]);
  session.initial = { ...query };
  await act(async () => root.render(<WorkOrdersPage />));
  expect(host.textContent).toContain(title);
});

test('fixed source alone remains an empty queue', async () => {
  await act(async () => root.render(<WorkOrdersPage fixedSource="report" />));
  expect(host.textContent).toContain('当前队列没有工单');
});

test('refresh failure retains orders and retry recovers; forbidden clears previous results', async () => {
  selectAdminTarget(adminTargets[1]);
  let status = 200;
  vi.stubGlobal('fetch', vi.fn(async () => status === 200
    ? Response.json({ items: [{ id: 'retained-order', display_title: '保留的工单', source: 'report', state: 'assigned' }] })
    : Response.json({ message: '读取失败' }, { status })));
  await act(async () => root.render(<WorkOrdersPage />));
  status = 500;
  await act(async () => (host.querySelector('[aria-label="刷新"]') as HTMLButtonElement).click());
  expect(host.textContent).toContain('保留的工单');
  const retry = vi.mocked(toast.error).mock.calls.at(-1)?.[1]?.action;
  expect(retry).toBeTruthy();
  status = 200;
  if (!retry || typeof retry !== 'object' || !('onClick' in retry) || typeof retry.onClick !== 'function') throw new Error('缺少通知重试动作');
  const retryHost = document.createElement('div');
  const retryRoot = createRoot(retryHost);
  await act(async () => retryRoot.render(<button onClick={retry.onClick}>重试</button>));
  await act(async () => retryHost.querySelector('button')!.click());
  await act(async () => retryRoot.unmount());
  expect(host.textContent).toContain('保留的工单');
  status = 403;
  await act(async () => (host.querySelector('[aria-label="刷新"]') as HTMLButtonElement).click());
  expect(host.textContent).not.toContain('保留的工单');
  expect(host.textContent).toContain('未能加载工单');
});


test('v0 filtered empty queue retains its existing copy', async () => {
  session.initial = { states: 'assigned', tenant_id: 'tenant-a' };
  await act(async () => root.render(<LegacyWorkOrders />));
  expect(host.textContent).toContain('当前队列没有工单');
  expect(host.textContent).not.toContain('没有符合条件的工单');
});

test('v1 timeline preserves both reason and message', async () => {
  selectAdminTarget({ ...adminTargets[1], configured: true });
  session.initial = { record: 'order-timeline' };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'order-timeline', source: 'support', state: 'completed', config: {}, history: [
    { event: 'decided', at: '2026-12-15T00:02:03Z', actor: 'reviewer-one', reason: '第一行理由\n第二行理由', message: '执行结果待核实' },
  ] })));
  await act(async () => root.render(<WorkOrdersPage />));
  const timeline = [...host.querySelectorAll('section')].find(section => section.querySelector('h3')?.textContent === '操作时间线')!;
  expect(timeline.textContent).toContain('理由：第一行理由\n第二行理由');
  expect(timeline.textContent).toContain('说明：执行结果待核实');
  expect(timeline.textContent).toContain('reviewer-one');
});

test('v1 applied filters remove a single progress and clear editable scope while retaining queue', async () => {
  selectAdminTarget(adminTargets[1]);
  session.initial = { queue: 'handled', states: 'assigned,completed', conclusions: 'approved', domain: 'review', source: 'publication', activity_date: '2026-12-14', tenant_id: 'tenant-0' };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { requests.push(url); return Response.json({ items: [], can_manage: true, actor_tenant_id: null }); }));
  await act(async () => root.render(<WorkOrdersPage />));
  const remove = host.querySelector<HTMLButtonElement>('[aria-label="移除筛选：进度：' + '已完成' + '"]');
  expect(remove).not.toBeNull();
  await act(async () => remove!.click());
  expect(latest().searchParams.get('states')).toBe('assigned');
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '清空筛选')!.click());
  expect(latest().searchParams.get('queue')).toBe('handled');
  for (const key of ['states', 'conclusions', 'domain', 'source', 'tenant_id', 'activity_date']) expect(latest().searchParams.has(key)).toBe(false);
});

test('v1 clear preserves locked source and does not expose restricted tenant', async () => {
  selectAdminTarget(adminTargets[1]);
  session.initial = { queue: 'mine', states: 'assigned', conclusions: 'approved', tenant_id: 'private-tenant' };
  await act(async () => root.render(<WorkOrdersPage fixedSource="publication" />));
  expect(host.querySelector('[aria-label="已生效筛选"]')?.textContent).not.toContain('private-tenant');
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '清空筛选')!.click());
  expect(latest().searchParams.get('source')).toBe('publication');
  expect(latest().searchParams.get('domain')).toBe('review');
  expect(latest().searchParams.get('tenant_id')).toBe('private-tenant');
  expect(latest().searchParams.get('queue')).toBe('mine');
});
test('v1 队列显示与列表同一筛选的数量，读取失败显示占位而不是 0', async () => {
  selectAdminTarget(adminTargets[1]);
  let fail = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    requests.push(url);
    if (url.includes('/work-orders/counts')) return fail ? Response.json({ code: 'unavailable', message: '暂不可用' }, { status: 503 })
      : Response.json({ counts: { all: 12, team: 7, available: 3, mine: 2, exception: 0, completed: 5, handled: 4, reviewed: 1, unassigned: 1 }, as_of: '2026-12-17T00:00:00Z' });
    return Response.json({ items: [], can_manage: true });
  }));
  await act(async () => root.render(<WorkOrdersPage />));
  const queueOptions = () => [...controls()[0].options].map(option => option.textContent);
  expect(queueOptions()).toContain('我的待办 · 2');
  expect(queueOptions()).toContain('全部工单 · 12');
  expect(queueOptions()).toContain('执行异常 · 0');
  await choose(typeSelect(), 'review');
  const counted = new URL(requests.filter(url => url.includes('/work-orders/counts')).at(-1)!, 'http://localhost');
  expect(counted.searchParams.get('domain')).toBe('review');
  expect(counted.searchParams.has('queue')).toBe(false);
  expect(counted.searchParams.has('cursor')).toBe(false);
  fail = true;
  await choose(sourceSelect(), 'generation');
  expect(queueOptions()).toContain('我的待办 · —');
});
