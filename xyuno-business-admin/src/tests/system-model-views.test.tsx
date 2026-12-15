// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { ModelPricesPage, accessChecks } from '../live/domains/billing/model-prices';
import { ModelUsagePage } from '../live/domains/billing/model-usage';

const state = vi.hoisted(() => ({
  query: { channel: 'qwen', view: 'access', date_from: '2026-12-01', date_to: '2026-12-14', user_id: 'u1', tenant_id: 't1', request_id: 'req1', status: 'settled', sort: 'model:asc', cursor: 'old' } as Record<string, string>,
  distribution: undefined as undefined | Record<string, unknown>,
  pricesRefresh: vi.fn(), usageRefresh: vi.fn(),
}));
vi.mock('../live/infra/query', async () => {
  const { useState } = await import('react');
  return { useQuery: () => {
    const [query, setQuery] = useState(state.query);
    return [query, (patch: Record<string, string>) => setQuery(previous => {
      state.query = {...previous, ...patch};
      return state.query;
    })];
  }};
});
vi.mock('@tanstack/react-router', async () => {
  const React = await import('react');
  return {
    Link: ({children, search}: {children: React.ReactNode; search?: Record<string,string>}) => React.createElement('a', {href: '/billing?' + new URLSearchParams(search)}, children),
    useRouter: () => undefined, useNavigate: () => vi.fn(), useSearch: () => state.query,
    useLocation: () => ({pathname: '/system-models'}),
  };
});
vi.mock('../live/infra/resource', () => ({ useResourceRead: (path: string) => ({
  data: path.includes('prices') ? {
    distribution: state.distribution,
    routes: [{model: 'enabled-model', channel: 'qwen', enabled: true}, {model: 'disabled-model', channel: 'qwen', enabled: false}],
    items: [{model: 'priced-only', mode:'free', enabled:true}, {model: 'disabled-model', mode: 'free', enabled: false}],
  } : {request_count: '0', total_tokens: '0', charged: '0', by_model: [], by_channel: [], by_purpose: [], trend: [], window: {}},
  loading: false, error: undefined,
  refresh: path.includes('prices') ? state.pricesRefresh : state.usageRefresh,
}) }));
vi.mock('../live/auth/session', () => ({useAdmin: () => ({role: 'superadmin', profile: {role: 'superadmin'}})}));
vi.mock('../live/shared/action-dialog', () => ({ActionDialog: ({onClose}: {onClose: () => void}) => <div role="dialog" aria-label="售价编辑"><button onClick={onClose}>取消编辑</button></div>}));

test('系统模型页签保留状态筛选和查询，清除恢复并联动刷新两类资源', async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.trim().startsWith(label))!;
  const click = (label: string) => act(async () => button(label).click());
  const tab = (label: string) => act(async () => {
    const target = Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]')).find(item => item.textContent === label)!;
    target.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, button: 0}));
    target.click();
  });
  try {
    await act(async () => root.render(<ModelUsagePage />));
    expect(button('待核对').textContent).toContain('1');
    await click('待核对');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
    await click('路由已停用');
    expect(host.textContent).toContain('没有符合条件的模型');
    await click('清除状态筛选');
    await click('路由已停用');
    await click('售价停用');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
    await tab('用量分析');
    expect(state.query).toMatchObject({view: 'usage', channel: 'qwen'});
    await tab('模型接入');
    expect(button('路由已停用').getAttribute('aria-pressed')).toBe('true');
    expect(button('售价停用').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
    await click('disabled-model');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('模型详情');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('当前未启用节点分发');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('免费（配置售价已停用）');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('配置售价');
    expect(document.querySelector('[role="dialog"] h3')?.getAttribute('tabindex')).toBe('0');
    const bill = Array.from(document.querySelectorAll<HTMLAnchorElement>('[role="dialog"] a')).find(a => a.textContent === '查看调用账单')!;
    const params = new URL(bill.href).searchParams;
    expect(params.get('model')).toBe('disabled-model');
    expect(params.get('channel')).toBe('qwen');
    expect(Object.fromEntries(params)).toEqual({
      model: 'disabled-model', channel: 'qwen', date_from: '2026-12-01', date_to: '2026-12-14',
      user_id: 'u1', tenant_id: 't1', request_id: 'req1', status: 'settled',
    });
    expect(params.has('sort')).toBe(false);
    expect(params.has('view')).toBe(false);
    expect(params.has('cursor')).toBe(false);
    await act(async () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent === '关闭')!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(button('路由已停用').getAttribute('aria-pressed')).toBe('true');
    await click('清除状态筛选');
    await click('enabled-model');
    const detail = document.querySelector('[role="dialog"]')!;
    expect(detail.textContent).toContain('免费（未配置售价）');
    expect(detail.textContent).toContain('未记录');
    expect(detail.textContent).toContain('用量');
    expect(detail.textContent).toContain('未配置售价，当前免费');
    await act(async () => Array.from(detail.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '设置售价')!.click());
    expect(document.querySelector('[aria-label="售价编辑"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('模型详情');
    await click('取消编辑');
    await click('enabled-model');
    await act(async () => Array.from(detail.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '关闭')!.click());
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    await click('刷新');
    expect(state.pricesRefresh).toHaveBeenCalledOnce();
    expect(state.usageRefresh).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test('接入检查区分零项、单项、多项与未知状态', () => {
  expect(accessChecks(undefined, undefined, undefined, false, false)).toHaveLength(0);
  expect(accessChecks({enabled:true}, {mode:'free',enabled:true}, undefined, false, false)).toHaveLength(0);
  expect(accessChecks({enabled:true}, undefined, undefined, false, false)).toHaveLength(1);
  expect(accessChecks({enabled:true}, undefined, {state:'active'}, false, false)).toHaveLength(2);
  expect(accessChecks(undefined, undefined, {state:'active'}, true, false)).toHaveLength(1);
  expect(accessChecks({enabled:true}, {mode:'free'}, {state:'unavailable'}, false, false)[0].text).toContain('暂无法核对');
  expect(accessChecks({enabled:true}, undefined, undefined, false, true).every(check => !check.price)).toBe(true);
});


test('仅历史用量保留原模型账单入口，汇总刷新时不作分类', async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const summary = {by_model: [{key: 'retired-model', request_count: '3'}]};
  try {
    await act(async () => root.render(<ModelPricesPage embedded summary={summary} />));
    const history = () => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.startsWith('仅历史用量'))!;
    expect(history().textContent).toContain('1');
    await act(async () => history().click());
    await act(async () => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'retired-model')!.click());
    expect(document.body.textContent).toContain('历史结算以原模型 ID 的调用账单为准');
    expect(document.body.querySelector('a[href*="model=retired-model"]')).not.toBeNull();
    await act(async () => root.render(<ModelPricesPage embedded summary={summary} summaryPending />));
    expect(history().disabled).toBe(true);
    expect(history().textContent).toContain('—');
    expect(document.body.textContent).not.toContain('该模型在所选期间有调用记录');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});


test('历史筛选按分发目录、当前售价与真实请求区分', async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const summary = {by_model: [
    {key:'retired-model', request_count:'3'},
    {key:'distributed-model', request_count:'2'},
    {key:'disabled-model', request_count:'4'},
    {key:'zero-model', request_count:'0'},
    {key:'priced-only', request_count:'8'},
  ]};
  const history = () => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.startsWith('仅历史用量'))!;
  try {
    state.distribution = {state:'active',models:[{id:'distributed-model'}]};
    await act(async () => root.render(<ModelPricesPage embedded summary={summary} />));
    expect(history().textContent).toContain('1');
    await act(async () => history().click());
    expect(host.textContent).toContain('retired-model');
    expect(host.textContent).not.toContain('distributed-model');
    expect(host.textContent).not.toContain('zero-model');
    expect(host.textContent).not.toContain('priced-only');
    expect(host.textContent).not.toContain('disabled-model');
    state.distribution = {state:'active'};
    await act(async () => root.render(<ModelPricesPage embedded summary={summary} />));
    expect(history().disabled).toBe(true);
    expect(history().textContent).toContain('—');
    state.distribution = {state:'unavailable'};
    await act(async () => root.render(<ModelPricesPage embedded summary={summary} />));
    expect(history().disabled).toBe(true);
    expect(history().textContent).toContain('—');
    expect(host.textContent).not.toContain('没有符合条件的模型');
    expect(host.textContent).toContain('清除状态筛选');
    state.distribution = undefined;
    await act(async () => root.render(<ModelPricesPage embedded summary={summary} />));
    expect(history().textContent).toContain('2');
  } finally { state.distribution = undefined; await act(async () => root.unmount()); host.remove(); }
});
