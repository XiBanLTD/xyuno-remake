// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, test, vi } from 'vitest';
import { ModelPricesPage, accessChecks } from '../live/domains/billing/model-prices';
import { requestLedgerSearch, ModelUsagePage } from '../live/domains/billing/model-usage';

const state = vi.hoisted(() => ({
  query: { channel: 'qwen', view: 'access', date_from: '2026-12-01', date_to: '2026-12-14', user_id: 'u1', tenant_id: 't1', request_id: 'req1', status: 'settled', sort: 'model:asc', cursor: 'old' } as Record<string, string>,
  distribution: undefined as undefined | Record<string, unknown>,
  pricesRefresh: vi.fn(), usageRefresh: vi.fn(),
}));
// Every useQuery call shares one search object, as the router does.
const listeners = vi.hoisted(() => new Set<() => void>());
vi.mock('../live/infra/query', async () => {
  const { useSyncExternalStore } = await import('react');
  return { useQuery: () => {
    const query = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => state.query);
    return [query, (patch: Record<string, string>) => {
      state.query = {...state.query, ...patch};
      listeners.forEach(listener => listener());
    }];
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
// Access filters live in the shared query now; each test starts without them.
beforeEach(() => { state.query = Object.fromEntries(Object.entries(state.query).filter(([key]) => !key.startsWith('access_'))); });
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
      source: 'model-prices-list', model: 'disabled-model', channel: 'qwen', date_from: '2026-12-01', date_to: '2026-12-14',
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

test('分发快照收录独立于路由且不表示节点或调用确认', async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    state.distribution = {state:'active', sequence:12, models:[{id:'enabled-model',version:3}]};
    await act(async () => root.render(<ModelPricesPage embedded />));
    expect(host.textContent).toContain('分发快照');
    expect(host.textContent).toContain('已收录 · 模型 v3 · 快照序列 12');
    expect(host.textContent).toContain('路由启用');
    expect(host.textContent).toContain('未收录');
    expect(host.textContent).not.toContain('已分发');
    expect(host.textContent).not.toContain('全部节点确认');
    state.distribution = {state:'unavailable'};
    await act(async () => root.render(<ModelPricesPage embedded />));
    expect(host.textContent).toContain('状态不可用');
    expect(host.textContent).not.toContain('未收录');
    state.distribution = {state:'disabled'};
    await act(async () => root.render(<ModelPricesPage embedded />));
    expect(host.textContent).toContain('未启用');
    expect(host.textContent).not.toContain('未收录');
  } finally {state.distribution = undefined; await act(async () => root.unmount()); host.remove();}
});

test('快照收录缺路由时用量未读取不遮蔽检查', async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{state.distribution={state:'active',sequence:9,models:[{id:'snapshot-only',version:2,pricing_ref:'price:snapshot-only:1'}]};await act(async()=>root.render(<ModelPricesPage embedded/>));await act(async()=>Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent==='snapshot-only')!.click());const detail=document.querySelector('[role="dialog"]')!;
 expect(detail.textContent).toContain('当前快照已收录，但本地路由缺失或停用');expect(detail.textContent).toContain('已收录 · 模型 v2 · 快照序列 9');expect(detail.textContent).toContain('暂无路由');expect(detail.textContent).toContain('受管售价缺失，调用将被拒绝');expect(detail.textContent).not.toContain('当前免费');expect(Array.from(detail.querySelectorAll('button')).some(b=>b.textContent==='设置售价')).toBe(false);expect(detail.textContent).toContain('用量尚未读取，暂无法判断历史调用');expect(detail.textContent).not.toContain('可能仅有历史记录');expect(detail.textContent).not.toContain('模型接入信息尚未确认');
 }finally{state.distribution=undefined;await act(async()=>root.unmount());host.remove();}
});

test('用量到调用账单传递同口径筛选并标记返回来源', async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  state.query = {view:'usage',user_id:'u1',tenant_id:'t1',model:'historical-model',date_from:'2026-12-01',date_to:'2026-12-14',channel:'qwen',status:'settled',request_id:'req1'};
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ModelUsagePage />));
    const link = [...host.querySelectorAll('a')].find(item => item.textContent === '查看调用账单')!;
    const search = new URL(link.href, 'http://localhost').searchParams;
    for (const key of ['user_id','tenant_id','model','date_from','date_to','channel','status','request_id']) expect(search.get(key)).toBe(state.query[key]);
    expect(search.get('source')).toBe('model-usage-list');
    expect(search.has('view')).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

 test('账单流水目标严格匹配调用身份且保留原筛选', () => {
   const query = {usage_id:'usage1',tenant_id:'filter-tenant',source:'model-usage-list',work_order_id:'old'};
   const data = {id:'usage1',account_id:'account1',tenant_id:'actual-tenant',price:{revision:1, input_price:'0'}};
   const row = {id:'entry1'};
   expect(requestLedgerSearch(query,data,row)).toMatchObject({account_id:'account1',ledger_entry_id:'entry1',from_usage_id:'usage1',tenant_id:'filter-tenant',source:'model-usage-list',work_order_id:undefined,usage_id:undefined});
   expect(requestLedgerSearch(query,{...data,id:'other'},row)).toBeUndefined();
   expect(requestLedgerSearch(query,{...data,id:undefined},row)).toBeUndefined();
   expect(requestLedgerSearch(query,{...data,account_id:null},row)).toBeUndefined();
   expect(data.price).toEqual({revision:1,input_price:'0'});
 });

test('防护深链直接打开指定模型策略，返回详情保留筛选', async () => {
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const returned=vi.fn();
 state.distribution={state:'active',sequence:'9',models:[{id:'enabled-model',version:2,guardrail_policy_ref:'policy-a',guardrail_policy:{ref:'policy-a',configured:true,available:true,mode:'observe',version:'p2',source:'business_configuration'}}]};
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try {
  await act(async()=>root.render(<ModelPricesPage model="enabled-model" detailQuery={{feature:'guardrail'}} onGuardrailReturn={returned}/>));
  const drawer=()=>document.querySelector('[role="dialog"]')!;
  expect(drawer().textContent).toContain('模型防护策略');expect(drawer().textContent).toContain('policy-a');expect(drawer().textContent).toContain('p2');
  await act(async()=>Array.from(drawer().querySelectorAll('button')).find(b=>b.textContent==='返回模型详情')!.click());
  expect(drawer().textContent).toContain('模型详情');expect(drawer().textContent).toContain('查看防护策略');expect(returned).toHaveBeenCalledOnce();
  expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
 } finally {await act(async()=>root.unmount());host.remove();state.distribution=undefined;}
});

test('防护通用关闭回列表且再开模型不残留策略，usage视图不处理防护深链',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);const returned=vi.fn();
 try {
  await act(async()=>root.render(<ModelPricesPage model="enabled-model" detailQuery={{feature:'guardrail',view:'usage'}} onGuardrailReturn={returned}/>));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async()=>root.render(<ModelPricesPage model="enabled-model" detailQuery={{feature:'guardrail',view:'access'}} onGuardrailReturn={returned}/>));
  const drawer=()=>document.querySelector('[role="dialog"]');
  expect(drawer()?.textContent).toContain('模型防护策略');
  await act(async()=>Array.from(drawer()!.querySelectorAll('button')).find(b=>b.textContent==='关闭')!.click());
  expect(drawer()).toBeNull();expect(returned).toHaveBeenCalledOnce();
  await act(async()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='enabled-model')!.click());
  expect(drawer()?.textContent).toContain('模型详情');expect(drawer()?.textContent).not.toContain('返回模型详情');
  expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
 }finally{await act(async()=>root.unmount());host.remove();}
});
