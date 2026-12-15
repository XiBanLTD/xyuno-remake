// @vitest-environment jsdom
import '../ui-controls';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LegacyCreatorWorkflows } from '@/live/compat/v0/workflows';
import { WorkflowPage } from '@/live/domains/workflows/editor';
import { OrderAction } from '@/live/domains/workflows/decision';
import { adminTargets, selectAdminTarget } from '@/live/infra/target';
import type { Row } from '@/live/infra/api';
const queryState = vi.hoisted(() => ({ value: { source: 'report', domain: 'report', tenant_id: 'old-team' } }));
vi.mock('@/live/infra/query', () => ({ useQuery: () => [queryState.value, vi.fn()] }));
vi.mock('@/live/auth/session', () => ({ useAdmin: () => ({ token: 'old-creator-token', profile: { role: 'admin' } }) }));
let host: HTMLDivElement, root: Root;
const order: Row = { id: 'old-order', source: 'creator', domain: 'creator', revision: 7, attempt_id: 'attempt-2', account_id: 'old-user', config: { actions: ['approve'] } };
beforeEach(() => {
  queryState.value = { source: 'report', domain: 'report', tenant_id: 'old-team' };
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  selectAdminTarget({ ...adminTargets[0], configured: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); selectAdminTarget(adminTargets[1]); vi.unstubAllGlobals(); });
const button = (label: string) => [...document.querySelectorAll('button')].find(node => node.textContent === label)!;
const click = (label: string) => act(async () => button(label).click());
async function change(selector: string, value: string) {
  const node = document.querySelector(selector) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

test('old creator approval reuses shared decision, keeps one request after a lost response and reconciles on the old target', async () => {
  const calls: { url: string; init: RequestInit }[] = [], saved = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (calls.length === 1) throw Error('lost response');
    return Response.json({id:'old-order',source:'creator',lookup_matched:true,state:calls.length === 2 ? 'unknown' : 'completed',revision:8});
  }));
  await act(async () => root.render(<OrderAction order={order} operation="decide" close={vi.fn()} saved={saved} />));
  await change('select', 'approved'); await click('提交审核决定');
  expect(button('取消').disabled).toBe(true); expect(saved).not.toHaveBeenCalled();
  await click('核实同一请求');
  expect(calls[1].url).toBe('/business-targets/v0/product/work-orders/old-order/receipt');
  expect(JSON.parse(String(calls[1].init.body))).toEqual({lookup_only:true,source:'creator',operation:'decide',original_body:JSON.parse(String(calls[0].init.body))});
  expect(calls[1].init.headers).toEqual(calls[0].init.headers);
  expect(JSON.parse(String(calls[0].init.body))).toEqual({ revision: 7, conclusion: 'approved', reason: '' });
  await click('核实执行结果');
  expect(calls.every(call => call.url.startsWith('/business-targets/v0/product/work-orders/old-order'))).toBe(true);
  expect(calls.at(-1)?.url.endsWith('/receipt')).toBe(true);
  expect(calls.filter(call => call.url.endsWith('/decide'))).toHaveLength(1); expect(saved).toHaveBeenCalledTimes(1);
});

test('old creator rejection requires a reason and preserves it when continuing to edit', async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ state: 'completed' })); vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(<OrderAction order={order} operation="decide" close={vi.fn()} saved={vi.fn()} />));
  await change('select', 'rejected'); expect(button('提交审核决定').disabled).toBe(true);
  await change('textarea', '申请说明不符合要求'); await click('取消'); await click('继续编辑');
  expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('申请说明不符合要求');
  await click('提交审核决定');
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toMatchObject({ conclusion: 'rejected', reason: '申请说明不符合要求' });
});

test('a pending original request cannot be retried after target switch even if its component remains mounted', async () => {
  const { toast } = await import('sonner');
  const notification = vi.spyOn(toast, 'error').mockImplementation(() => 'creator-request-error');
  const fetcher = vi.fn(async () => { throw Error('lost response'); }); vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(<OrderAction order={order} operation="claim" close={vi.fn()} saved={vi.fn()} />));
  await click('领取工单'); expect(fetcher).toHaveBeenCalledTimes(1);
  await act(async () => selectAdminTarget(adminTargets[1])); await click('核实同一请求');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain('重新打开原工单后核实');
  expect(notification).toHaveBeenLastCalledWith(expect.stringContaining('重新打开原工单后核实'), expect.objectContaining({id:expect.any(String)}));
  notification.mockRestore();
});


test('old creator flow configuration keeps creator source and the selected old tenant', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ items: [], can_manage: true, actor_id: 'root', create_tenant_id: 'root' });
  }));
  await act(async () => root.render(<WorkflowPage initialDomain="creator" initialSource="creator" allowedSources={['creator']} createTenant="old-team" />));
  await click('新建流程');
  expect(document.body.textContent).toContain('流程所属租户　old-team');
  expect(document.querySelector('option[value="generation"]')).toBeNull();
  await click('保存草稿');
  const write = calls.find(call => call.init.method === 'POST')!;
  expect(write.url).toBe('/business-targets/v0/product/workflows');
  expect(JSON.parse(String(write.init.body))).toMatchObject({ tenant_id: 'old-team', domain: 'creator', source: 'creator', config: { name: '创作者申请', actions: ['approve'] } });
});

test('v0 report flow only offers legacy actions while shared v1 editor retains its actions', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {calls.push({url, init});return Response.json({items:[],can_manage:true,can_suspend:true,actor_id:'root',create_tenant_id:'root'});}));
  await act(async()=>root.render(<WorkflowPage initialDomain="report" initialSource="report" allowedSources={['creator','report']} allowedReportActions={['none','hide','suspend']} createTenant="old-team" />));
  await click('新建流程');
  expect(document.body.textContent).toContain('举报成立后的可选处置');
  expect(document.body.textContent).not.toContain('下架并停用');
  await click('保存草稿');
  expect(JSON.parse(String(calls.find(c=>c.init.method==='POST')!.init.body))).toMatchObject({tenant_id:'old-team',domain:'report',source:'report',config:{actions:['hide']}});
});

test('old report hide preserves shared decision body and submits to independent v0 runtime', async () => {
 const fetcher=vi.fn(async (_url:string,_init:RequestInit)=>Response.json({state:'completed'}));vi.stubGlobal('fetch',fetcher);
 await act(async()=>root.render(<OrderAction order={{...order,source:'report',domain:'report',can_suspend:true,evidence:{target_type:'post',target_id:'old-post'},config:{actions:['hide']}}} operation="decide" close={vi.fn()} saved={vi.fn()}/>));
 await change('select','upheld');await change('textarea','旧举报核实成立');await click('提交审核决定');
 expect(fetcher.mock.calls[0][0]).toBe('/business-targets/v0/product/work-orders/old-order/decide');
 expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toEqual({revision:7,conclusion:'upheld',action:'hide',reason:'旧举报核实成立'});
});

test('shared default v1 report editor retains composite actions', async () => {
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({items:[],can_manage:true,can_suspend:true,actor_id:'root',create_tenant_id:'team'})));
 await act(async()=>root.render(<WorkflowPage initialDomain="report" initialSource="report" />));await click('新建流程');
 await change('form select','report');
 expect(document.body.textContent).toContain('下架内容并停用账号');expect(document.body.textContent).toContain('驳回待审作品');
});


test('v0 workflow wrapper honors report source and target tenant from the report queue link', async () => {
 const calls:{url:string;init:RequestInit}[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{calls.push({url,init});return Response.json({items:[],can_manage:true,can_suspend:true,actor_id:'root',create_tenant_id:'root'});}));
 await act(async()=>root.render(<LegacyCreatorWorkflows/>));
 expect((document.querySelector('select') as HTMLSelectElement).value).toBe('source:report');
 await click('新建流程');await click('保存草稿');
 expect(JSON.parse(String(calls.find(c=>c.init.method==='POST')!.init.body))).toMatchObject({tenant_id:'old-team',domain:'report',source:'report',config:{actions:['hide']}});
});


test('mounted v0 workflow navigation replaces creator scope with report scope and resets editor tenant', async () => {
 const calls:{url:string;init:RequestInit}[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{calls.push({url,init});return Response.json({items:[],can_manage:true,can_suspend:true,actor_id:'root',create_tenant_id:'root'});}));
 queryState.value={source:'creator',domain:'creator',tenant_id:'creator-team'};
 await act(async()=>root.render(<LegacyCreatorWorkflows/>));
 expect((document.querySelector('select') as HTMLSelectElement).value).toBe('source:creator');
 queryState.value={source:'report',domain:'report',tenant_id:'report-team'};
 await act(async()=>root.render(<LegacyCreatorWorkflows/>));
 expect((document.querySelector('select') as HTMLSelectElement).value).toBe('source:report');
 await click('新建流程');await click('保存草稿');
 expect(JSON.parse(String(calls.find(c=>c.init.method==='POST')!.init.body))).toMatchObject({tenant_id:'report-team',domain:'report',source:'report',config:{actions:['hide']}});
});
