// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AccountStatistics, DataStatisticsPage } from '@/live/domains/analytics/data-statistics';
const notifications = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: notifications }));
let query: Record<string,string>;
const update = vi.fn((patch: Record<string,string|undefined>) => {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete query[key]; else query[key] = value;
  }
});
vi.mock('@/live/infra/query', () => ({useQuery: () => [query, update]}));
vi.mock('@/live/auth/session', () => ({useAdmin: () => ({token:'statistics-test'})}));
const period = {date_from:'2026-11-02',date_to:'2026-11-08'};
const payload = {
  window: period,
  model: {total_tokens: null, request_count: '2', conflict_count: '2'},
  content: {
    complete: false,
    categories: [],
    pending_categories: ['messages'],
    message_count: '7',
    dimensions: [
      {category: 'messages', dimension: 'user', item_count: '7', structured_bytes: '1024'},
      {category: 'assets', dimension: 'ready', item_count: '2', asset_bytes: '2048'},
    ],
  },
  trend: [{day: '2026-11-03', request_count: '2', total_tokens: null}],
  as_of: '2026-11-30T00:00:00Z',
};
let host: HTMLDivElement, root: Root, calls: URL[];
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true,ResizeObserver:class {observe(){} unobserve(){} disconnect(){}}});
  window.matchMedia = vi.fn().mockReturnValue({matches:false,addEventListener(){},removeEventListener(){}});
  calls=[];query={...period,tenant_id:'t1',model:'model-a',channel:'api'};
  vi.stubGlobal('fetch',vi.fn(async (raw: string) => {
    const url=new URL(raw,'http://local');calls.push(url);
    return Response.json(payload);
  }));
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async () => {await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.clearAllMocks();});
const render = async () => {await act(async()=>{root.render(<DataStatisticsPage/>);await new Promise(r=>setTimeout(r,20));});};
test('旧内容链接进入合并总览，内容独立按租户读取，期间筛选不改变存量请求',async()=>{
  query.view='content';await render();
  expect([...host.querySelectorAll('[aria-label="用户统计视图"] [role=tab]')].map(el=>el.textContent)).toEqual(['总览','用户明细']);
  expect(host.querySelector('[aria-label="期间模型用量"]')).toBeTruthy();
  expect(host.textContent).toContain('当前内容存量');
  expect(host.textContent).toContain('当前内容构成');
  expect(host.textContent).toContain('历史内容回填中');
  const facts = [...host.querySelectorAll('dt')];
  const userMessages = facts.find(el => el.textContent === '消息 · 用户');
  const readyAssets = facts.find(el => el.textContent === '附件 · 就绪');
  const conflicts = facts.find(el => el.textContent === '记录冲突请求');
  expect(userMessages?.nextElementSibling?.textContent).toContain('7 条');
  expect(userMessages?.nextElementSibling?.querySelector('[title="1,024 B"]')).toBeTruthy();
  expect(readyAssets?.nextElementSibling?.querySelector('[title="2,048 B"]')).toBeTruthy();
  expect(userMessages?.closest('details')).toBeNull();
  expect(readyAssets?.closest('details')).toBeNull();
  expect(conflicts?.nextElementSibling?.textContent).toBe('2');
  const content=calls.find(url=>url.searchParams.get('include')==='content')!;
  expect(Object.fromEntries(content.searchParams)).toEqual({include:'content',tenant_id:'t1'});
  const usage=calls.find(url=>!url.searchParams.has('include'))!;
  expect(Object.fromEntries(usage.searchParams)).toMatchObject({...period,tenant_id:'t1',model:'model-a',channel:'api'});
  query={...query,model:'model-b',date_from:'2026-11-01'};await render();
  expect(calls.filter(url=>url.searchParams.has('include'))).toHaveLength(1);
  expect(calls.at(-1)?.searchParams.get('model')).toBe('model-b');
  expect(host.querySelector('[aria-label="每日指标"] [aria-selected=true]')?.textContent).toBe('请求数');
});
test('计费用量不可用仍显示当前内容，内容失败也不隐藏期间用量',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(raw:string)=>{
    const url=new URL(raw,'http://local');
    return url.searchParams.has('include') ? Response.json(payload) : Response.json({error:{code:'billing_unavailable',message:'计费暂不可用'}},{status:503});
  }));
  await render();
  expect(notifications.error).toHaveBeenCalledWith('计费暂不可用', expect.any(Object));
  expect(host.textContent).not.toContain('计费暂不可用');
  expect(host.textContent).toContain('当前内容构成');
  expect(host.querySelector('[aria-label="期间模型用量"]')).toBeNull();
  await act(async()=>root.unmount());root=createRoot(host);
  vi.stubGlobal('fetch',vi.fn(async(raw:string)=>{
    const url=new URL(raw,'http://local');
    return url.searchParams.has('include') ? Response.json({error:{code:'content_unavailable',message:'内容暂不可用'}},{status:503}) : Response.json(payload);
  }));
  await render();
  expect(notifications.error).toHaveBeenCalledWith('内容暂不可用', expect.any(Object));
  expect(host.textContent).not.toContain('内容暂不可用');
  expect(host.querySelector('[aria-label="期间模型用量"]')).toBeTruthy();
  expect(host.textContent).not.toContain('当前内容构成');
});

test('账号统计按日期模型查询且保持账号独立端点',async()=>{
  await act(async()=>{root.render(<AccountStatistics row={{id:'user/1',tenant_id:'t1'}}/>);await new Promise(r=>setTimeout(r,20));});
  expect(calls[0].pathname).toContain('/accounts/user%2F1/data-statistics');
  expect(Object.fromEntries(calls[0].searchParams)).toMatchObject({...period,model:'model-a'});
  const model=host.querySelector<HTMLInputElement>('input[placeholder="全部"]')!;
  await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(model,'model-b');model.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>{host.querySelector('form[aria-label="账号用量筛选"]')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  expect(update).toHaveBeenLastCalledWith({...period,model:'model-b'});
});
