// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { catalogDraftCommand, deliveryLabel, ReleaseVerification, ModelCatalogPage } from '../features/model-catalog-page';
import { modelPublicationCommands } from '../features/model-publications';
const session = vi.hoisted(() => ({ platform: { request: vi.fn() }, bootstrap: { principal: { role: 'superadmin' } }, preview: false }));
vi.mock('@/api/session', () => ({ useSession: () => session }));
afterEach(() => vi.clearAllMocks());
it('creates an empty catalog draft with structured scopes and independent revision', () => {
    const providers = [{id:'p',revision:1,credential_ref:'ref',enabled:true}];
    const c = catalogDraftCommand(undefined, providers);
    expect(c.fields?.find(f => f.key === 'scopes')?.kind).toBe('scopes');
    const body = c.payload({ id: 'a/b', provider_id:'p', reason:'新草稿', context_tokens: 8192, output_tokens: 1024, scopes: [], pricing_ref: '', guardrail_policy_ref: '' }, '');
    expect(body.revision).toBe(0);
    expect(body.reason).toBe('新草稿');
    expect(body.model).not.toHaveProperty('reason');
    expect(catalogDraftCommand({id:'a',draft:{reason:'旧原因'}}, providers).fields?.find(f=>f.key==='reason')?.initial).toBeUndefined();
    expect(body.model).not.toHaveProperty('pricing_ref');
    expect(c.resolvePath?.(body)).toBe('/model-catalog/a%2Fb/draft');
    expect(() => c.payload({ context_tokens: 2048, output_tokens: 2048, scopes: [] }, '')).toThrow();
    const row = { id: 'a/b', revision: 3, draft: body.model };
    expect(catalogDraftCommand(row, providers).payload({ ...body.model as object }, '').revision).toBe(3);
    expect(modelPublicationCommands(row)[0].payload({ reason: '发布' }, '')).toEqual({ revision: 3, action: 'publish', reason: '发布' });
    expect(modelPublicationCommands(row)[3].payload({ reason: '恢复', target_version: 1 }, '')).toEqual({ revision: 3, reason: '恢复', target_version: 1 });
});
it('renders empty state, creation action, and preserves failed reads as errors', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    session.platform.request.mockResolvedValue({ items: [], lease_seconds: 30 });
    await act(async () => root.render(<ModelCatalogPage />));
    expect(host.textContent).toContain('暂无模型');
    expect(host.textContent).toContain('创建模型草稿');
    expect(session.platform.request.mock.calls.map(call => call[0])).toContain('/model-catalog');
    session.platform.request.mockRejectedValue(new Error('409 revision_conflict'));
    await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === '刷新')!.click(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('409 revision_conflict');
    await act(async () => root.unmount());
    host.remove();
});

it('requires a current matching acknowledgement and never infers disconnection from expiry', () => {
    const item = { tenant_id: 't', node_id: 'n', target_sequence: '9007199254740993', applied_sequence: '9007199254740993', acknowledged_at: null, lease_expires_at: '2030-01-01T00:00:00Z', emergency: false, state: 'confirmed' as const, failure_code: null };
    expect(deliveryLabel(item, 0)).toBe('已确认');
    expect(deliveryLabel({ ...item, applied_sequence: '9007199254740992' }, 0)).toBe('等待确认');
    expect(deliveryLabel({ ...item, lease_expires_at: null }, 0)).toBe('等待确认');
    expect(deliveryLabel(item, Date.parse('2030-01-01T00:00:00Z'))).toBe('租期已过期');
    expect(deliveryLabel({ ...item, state: 'failed' }, 0)).toBe('异常');
});
it('keeps catalog usable on status failures and retries status independently', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    session.platform.request.mockImplementation((path: string) => path.endsWith('/delivery/status') ? Promise.reject(new Error('503 unavailable')) : Promise.resolve({ items: [] }));
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<ModelCatalogPage />));
    expect(host.textContent).toContain('当前没有可用状态');
    expect(host.textContent).not.toContain('下列为上次');
    expect(host.textContent).toContain('暂无模型');
    const catalogCalls = session.platform.request.mock.calls.filter(c => c[0] === '/model-catalog').length;
    session.platform.request.mockImplementation(() => Promise.resolve({ items: [], lease_seconds: 30 }));
    await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === '刷新节点状态')!.click(); });
    expect(host.textContent).toContain('暂无节点');
    expect(session.platform.request.mock.calls.filter(c => c[0] === '/model-catalog')).toHaveLength(catalogCalls);
    await act(async () => root.unmount());
});
it('does not request status for a read-only identity', async () => {
    session.bootstrap.principal.role = 'viewer';
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModelCatalogPage />));
        expect(host.textContent).toContain('仅平台超级管理员');
        expect(session.platform.request).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        session.bootstrap.principal.role = 'superadmin';
    }
});

it('derives credential bindings from the selected registered provider and defaults to text', () => {
 const providers = [{id:'a',revision:1,credential_ref:'ref/a'}, {id:'b',revision:2,credential_ref:'ref/b'}];
 const command = catalogDraftCommand(undefined, providers);
 expect(command.fields?.find(f=>f.key==='capabilities')?.initial).toEqual(['text']);
 expect(command.fields?.some(f=>f.key==='provider_enabled'||f.key==='credential_ref')).toBe(false);
 expect(command.payload({provider_id:'b',credential_ref:'secret',context_tokens:8192,output_tokens:1024,scopes:[]},'').model).toHaveProperty('credential_ref','ref/b');
 expect(()=>command.payload({provider_id:'unknown',context_tokens:8192,output_tokens:1024,scopes:[]},'')).toThrow('已登记');
});
it('requires affected publication revisions and a separate disable before rebinding', async () => {
 const {providerCommand} = await import('../features/model-catalog-page');
 const row = {id:'p',revision:3,display_name:'P',credential_ref:'ref',enabled:true,affected_models:[{id:'m',version:7,display_name:'M'}]};
 const c = providerCommand(row);
 expect(c.confirm).toBe('p');
 expect(c.hint).toContain('m v7');
 expect(()=>c.payload({...row,credential_ref:'next',enabled:false,reason:'更换'},'')).toThrow('先停用');
 expect(c.payload({...row,enabled:false,reason:'停用'},'')).toMatchObject({revision:3,enabled:false,affected_models:[{id:'m',version:7}]});
 expect(providerCommand({...row,enabled:false}).payload({...row,credential_ref:'next',reason:'更换'},'')).toHaveProperty('credential_ref','next');
 expect(providerCommand({...row,revision:0,credential_ref:'',enabled:false}).payload({...row,reason:'补登记'},'').revision).toBe(0);
});

it('preserves model details and emergency controls when provider reads fail', async () => {
 Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});
 const row = {id:'m',revision:1,status:'published',published_version:1,draft:{id:'m',display_name:'模型',provider_id:'p',credential_ref:'ref',scopes:[]}};
 session.platform.request.mockImplementation((path:string) => path === '/model-catalog/providers/list' ? Promise.reject(new Error('503 providers')) : Promise.resolve(path === '/model-catalog/m' ? {item:row,versions:[]} : {items:path === '/model-catalog' ? [row] : []}));
 const host = document.createElement('div'); document.body.append(host); const root=createRoot(host);
 try {
  await act(async()=>root.render(<ModelCatalogPage/>));
  expect(host.textContent).toContain('供应商加载失败');
  await act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent==='模型')!.click()});
  const button=(text:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===text)!;
  expect(button('发布模型').disabled).toBe(true);
  expect(button('发布下架').disabled).toBe(false);
  expect(button('紧急停用').disabled).toBe(false);
  expect(button('回滚并重新发布').disabled).toBe(false);
  expect(button('登记供应商').disabled).toBe(true);
  expect(host.textContent).toContain('无法发布草稿');
 } finally { await act(async()=>root.unmount());host.remove(); }
});

it('shows only recorded release modes and leaves historical modes unknown', async () => {
 const host=document.createElement('div'); const root=createRoot(host);
 try {
  await act(async()=>root.render(<ReleaseVerification verification={{pricing_mode:'tokens',guardrail_mode:'observe'}}/>));
  expect(host.textContent).toContain('按 Token');
  expect(host.textContent).toContain('观察');
  await act(async()=>root.render(<ReleaseVerification/>));
  expect(host.textContent).toContain('计费 未记录');
  expect(host.textContent).toContain('审核 未记录');
 } finally {await act(async()=>root.unmount());}
});
