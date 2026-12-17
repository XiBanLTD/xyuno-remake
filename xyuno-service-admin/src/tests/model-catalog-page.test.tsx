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

it('maps model and delivery raw states independently of translated labels', async () => {
    const { modelCatalogStatus } = await import('../features/model-catalog-page');
    const { deliveryStatus } = await import('../features/model-delivery-panel');
    expect(modelCatalogStatus('published')).toEqual({ label: '已发布', tone: 'success' });
    expect(modelCatalogStatus('emergency_disabled').tone).toBe('danger');
    expect(modelCatalogStatus(null).tone).toBe('neutral');
    expect(modelCatalogStatus('future').tone).toBe('neutral');
    const item = { state: 'confirmed', target_sequence: '2', applied_sequence: '2', lease_expires_at: '2030-01-01T00:00:00Z' } as import('../api/client').ModelDeliveryStatus;
    expect(deliveryStatus(item, 0).tone).toBe('success');
    expect(deliveryStatus({ ...item, state: 'pending' }, 0).tone).toBe('warning');
    expect(deliveryStatus({ ...item, state: 'failed' }, 0).tone).toBe('danger');
    expect(deliveryStatus({ ...item, state: 'future' as typeof item.state }, 0)).toEqual({ kind: 'unknown', label: '未知状态', tone: 'neutral' });
});

it('locates the ninth abnormal node and keeps all-node navigation available after refresh failure', async () => {
    const { DeliveryPanel } = await import('../features/model-delivery-panel');
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const copied = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
    const items = Array.from({ length: 9 }, (_, i) => ({ tenant_id: 't', node_id: `node-${i + 1}`, target_sequence: i === 8 ? '900719925474099312345' : '2', applied_sequence: i === 8 ? '900719925474099312344' : '2', acknowledged_at: null, lease_expires_at: '2099-01-01T00:00:00Z', emergency: false, state: i === 8 ? 'failed' : 'confirmed', failure_code: null }));
    const client = { request: vi.fn().mockResolvedValue({ items, lease_seconds: 30 }) };
    const host = document.createElement('div');
    const root = createRoot(host);
    const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label)!;
    try {
        await act(async () => root.render(<DeliveryPanel client={client as never} refresh={0} />));
        expect(host.textContent).not.toContain('node-9');
        await act(async () => button('仅看异常（1）').click());
        expect(host.textContent).toContain('node-9');
        expect(host.textContent).not.toContain('node-1');
        expect(host.textContent).toContain('8 / 9 个节点确认');
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="复制目标版本"]')!.click());
        expect(copied).toHaveBeenLastCalledWith('900719925474099312345');
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="复制已确认版本"]')!.click());
        expect(copied).toHaveBeenLastCalledWith('900719925474099312344');
        const mobileFields = host.querySelector('article dl')!;
        expect([...mobileFields.querySelectorAll('dt')].map(node => node.textContent)).toEqual(['目标版本：', '最近确认版本：', '该确认版本首次回执：', '租期到期时间：']);
        expect(mobileFields.querySelectorAll(':scope > div')).toHaveLength(4);
        expect(mobileFields.textContent).not.toContain(' · ');
        expect(host.querySelector('table [aria-label="复制目标版本"]')).toBeTruthy();
        expect(host.querySelector('table [aria-label="复制已确认版本"]')).toBeTruthy();
        client.request.mockRejectedValue(new Error('unavailable'));
        await act(async () => button('刷新节点状态').click());
        expect(host.textContent).toContain('状态未知');
        expect(button('仅看异常').disabled).toBe(true);
        await act(async () => button('全部节点').click());
        expect(host.textContent).toContain('node-1');
        client.request.mockResolvedValue({ items: items.slice(0, 8), lease_seconds: 30 });
        await act(async () => button('刷新节点状态').click());
        await act(async () => button('仅看异常（0）').click());
        expect(host.textContent).toContain('暂无异常节点');
        await act(async () => button('全部节点').click());
        expect(host.textContent).toContain('第 1 / 2 组');
        client.request.mockResolvedValue({ items: [{ ...items[0], applied_sequence: null }], lease_seconds: 30 });
        await act(async () => button('刷新节点状态').click());
        expect(host.textContent).toContain('尚未确认');
        expect(host.querySelector('[aria-label="复制已确认版本"]')).toBeNull();
    } finally { await act(async () => root.unmount()); }
});

it('prioritizes abnormal summary consistently over unknown nodes and errors over history', async () => {
    const { deliverySummary } = await import('../features/model-delivery-panel');
    const mixed = { error: false, loaded: true, total: 9, abnormal: true, unknown: true, confirmed: 7 };
    expect(deliverySummary(mixed)).toEqual({ label: '异常', tone: 'danger' });
    expect(deliverySummary({ ...mixed, error: true })).toEqual({ label: '状态未知', tone: 'neutral' });
    expect(deliverySummary({ ...mixed, abnormal: false })).toEqual({ label: '状态未知', tone: 'neutral' });
});

it('scopes delivery rows by both published tenant and node and labels snapshot sequences', async () => {
    const { DeliveryPanel } = await import('../features/model-delivery-panel');
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    const row = { tenant_id: 'tenant-a', node_id: 'node-a', target_sequence: '22', applied_sequence: '21', state: 'pending', lease_expires_at: null, acknowledged_at: null, emergency: false, failure_code: null };
    session.platform.request.mockResolvedValue({ items: [row, { ...row, tenant_id: 'other-tenant' }, { ...row, node_id: 'other-node' }], lease_seconds: 30 });
    await act(async () => root.render(<DeliveryPanel client={session.platform as never} refresh={0} model={{ id: 'model-a', version: '3', scopes: [{ tenant_id: 'tenant-a', configuration_ids: ['config-a'], node_ids: ['node-a', 'missing-node'] }, { tenant_id: 'tenant-a', configuration_ids: ['config-b'], node_ids: ['node-a', 'missing-node'] }] }} />));
    expect(host.textContent).toContain('模型 model-a · 发布版本 3');
    expect(host.textContent).not.toContain('other-tenant');
    expect(host.textContent).not.toContain('other-node');
    expect(host.textContent).toContain('0 / 2 个节点确认');
    expect(host.querySelectorAll('[role="status"] p')).toHaveLength(1);
    expect(host.textContent).toContain('与模型发布版本分别计数');
    expect(host.textContent).toContain('未读到节点状态：租户 tenant-a · 节点 missing-node');
    expect(host.textContent).not.toContain('全部确认');
    await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === '查看全目录节点')!.click(); });
    expect(host.textContent).toContain('other-tenant');
    expect(host.textContent).not.toContain('未读到节点状态');
    await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('仅看异常'))!.click(); });
    expect(host.textContent).toContain('暂无异常节点');
    await act(async () => root.render(<DeliveryPanel client={session.platform as never} refresh={0} focus={1} model={{ id: 'model-a', version: '3', scopes: [{ tenant_id: 'tenant-a', configuration_ids: ['config-a'], node_ids: ['node-a', 'missing-node'] }, { tenant_id: 'tenant-a', configuration_ids: ['config-b'], node_ids: ['node-a', 'missing-node'] }] }} />));
    expect(host.textContent).not.toContain('other-tenant');
    expect(host.textContent).not.toContain('暂无异常节点');
    expect(host.textContent).toContain('未读到节点状态：租户 tenant-a · 节点 missing-node');
    expect([...host.querySelectorAll('button')].find(b => b.textContent === '全部节点')?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => root.unmount()); host.remove();
});

it('merges identical published details and exposes changed drafts for comparison', async () => {
    const { PublishedModelDetails } = await import('../features/model-catalog-page');
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    const model = { id: 'test-model', capabilities: [], scopes: [] };
    const versions = [{ version: 2, model }];
    await act(async () => root.render(<PublishedModelDetails selected={{ published_version: 2, draft: { scopes: [], capabilities: [], id: 'test-model' } }} versions={versions} />));
    expect(host.textContent).toContain('与草稿一致');
    expect(host.querySelectorAll('dl')).toHaveLength(1);
    expect(host.querySelector('dd')?.textContent).toBe('test-model');
    await act(async () => root.render(<PublishedModelDetails selected={{ published_version: 2, draft: { ...model, id: 'draft-model' } }} versions={versions} />));
    const details = host.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toContain('草稿有变更');
    await act(async () => { details.open = true; });
    expect(details.textContent).toContain('draft-model');
    expect(host.textContent).toContain('test-model');
    await act(async () => root.unmount()); host.remove();
});

it('labels disabled publication content as retained history', async () => {
 const { PublishedModelDetails } = await import('../features/model-catalog-page');
 const host = document.createElement('div'); const root = createRoot(host);
 const model = {id:'retained', scopes:[]};
 await act(async () => root.render(<PublishedModelDetails selected={{status:'disabled',published_version:3,draft:model}} versions={[{version:3,action:'disable',model,actor_id:'operator',reason:'下架检查'}]} />));
 expect(host.textContent).toContain('下架版本保留内容');
 expect(host.textContent).not.toContain('当前发布内容');
 expect(host.textContent).toContain('操作人 operator · 原因：下架检查');
 await act(async () => root.unmount());
});

it('builds public model price links and rejects unsafe or missing production destinations', async () => {
 const { businessModelPriceUrl } = await import('../features/model-catalog-page');
 expect(businessModelPriceUrl('a/b 中文','https://admin.example/base/#productAdmin',false)).toBe('https://admin.example/base/system-models?view=access&model=a%2Fb+%E4%B8%AD%E6%96%87');
 expect(businessModelPriceUrl('m','',true)).toBe('http://127.0.0.1:5175/system-models?view=access&model=m');
 for(const base of ['', 'javascript:alert(1)','data:text/html,x','https://user:secret@example.com/']) expect(businessModelPriceUrl('m',base,false)).toBeNull();
});
it('uses published price identity and explicitly shows a missing published reference', async () => {
 const { PublishedModelDetails } = await import('../features/model-catalog-page');
 vi.stubEnv('VITE_BUSINESS_ADMIN_URL','https://business.example/ops/#productAdmin');
 const host=document.createElement('div'); const root=createRoot(host);
 const model={id:'public/id',pricing_ref:'price:public/id:2',scopes:[]};
 try {
 await act(async()=>root.render(<PublishedModelDetails selected={{published_version:2,draft:{...model,id:'draft',pricing_ref:'draft-price'}}} versions={[{version:2,model}]} />));
 const link=host.querySelector('a')!;
 expect(link.href).toBe('https://business.example/ops/system-models?view=access&model=public%2Fid');
 expect(link.target).toBe('_blank');expect(link.rel).toBe('noopener noreferrer');
 expect(link.parentElement?.textContent).toContain('发布版本售价引用：price:public/id:2');
 expect(link.parentElement?.textContent).not.toContain('draft-price');
 await act(async()=>root.render(<PublishedModelDetails selected={{published_version:2,draft:model}} versions={[{version:2,model:{id:'public/id',scopes:[]}}]} />));
 expect(host.querySelector('a')?.parentElement?.textContent).toContain('售价引用：未记录');
 await act(async()=>root.render(<PublishedModelDetails selected={{draft:model}} versions={[]} />));
 expect(host.querySelector('a')).toBeNull();
 }finally{await act(async()=>root.unmount());vi.unstubAllEnvs();}
});

it('deduplicates published pricing details while preserving draft comparison and unpublished fields', async () => {
 const { PublishedModelDetails } = await import('../features/model-catalog-page');
 const host=document.createElement('div'); const root=createRoot(host);
 const model={id:'m',pricing_ref:'price:m:2',scopes:[]};
 try {
 for(const status of ['published','disabled']) {
 await act(async()=>root.render(<PublishedModelDetails selected={{status,published_version:2,draft:{...model,pricing_ref:'price:m:3'}}} versions={[{version:2,model}]} />));
 expect(host.querySelectorAll(':scope > div > dl dt')).toHaveLength(2);
 expect([...host.querySelectorAll(':scope > div > dl dt')].some(n=>n.textContent==='价格引用')).toBe(false);
 expect(host.textContent).toContain(status==='disabled'?'保留版本售价引用：price:m:2':'发布版本售价引用：price:m:2');
 expect(host.querySelector('details')?.textContent).toContain('价格引用');
 expect(host.querySelector('details')?.textContent).toContain('price:m:3');
 }
 await act(async()=>root.render(<PublishedModelDetails selected={{draft:model}} versions={[]} />));
 expect([...host.querySelectorAll('dt')].some(n=>n.textContent==='价格引用')).toBe(true);
 }finally{await act(async()=>root.unmount());}
});

it('links formal guardrail associations without treating draft references or release verification as current configuration', async () => {
 const { PublishedModelDetails }=await import('../features/model-catalog-page');
 vi.stubEnv('VITE_BUSINESS_ADMIN_URL','https://business.example/base/#productAdmin');
 const host=document.createElement('div');const root=createRoot(host);
 const model={id:'public/a',guardrail_policy_ref:'policy-formal',scopes:[]};
 try {
 for(const status of ['published','disabled']) {
 await act(async()=>root.render(<PublishedModelDetails selected={{status,published_version:2,draft:{...model,id:'draft-id',guardrail_policy_ref:'policy-draft'}}} versions={[{version:2,model,verification:{guardrail_mode:'observe'}}]} />));
 const link=[...host.querySelectorAll('a')].find(a=>a.textContent==='查看业务防护关联 ↗')!;
 expect(link.href).toBe('https://business.example/base/system-models?view=access&model=public%2Fa&feature=guardrail');
 expect(new URL(link.href).searchParams.has('ref')).toBe(false);
 const priceLink=[...host.querySelectorAll('a')].find(a=>a.textContent==='查看业务端当前售价 ↗')!;
 expect(new URL(priceLink.href).searchParams.has('feature')).toBe(false);
 expect(link.target).toBe('_blank');expect(link.rel).toBe('noopener noreferrer');
 expect(link.parentElement?.textContent).toContain(status==='disabled'?'保留版本防护引用：policy-formal':'发布版本防护引用：policy-formal');
 expect(link.parentElement?.textContent).not.toContain('policy-draft');
 expect([...host.querySelectorAll(':scope > div > dl dt')].some(n=>n.textContent==='防护策略引用')).toBe(false);
 expect(host.querySelector('details')?.textContent).toContain('policy-draft');
 expect(host.textContent).toContain('发布核验方式：计费 未记录 · 审核 观察');
 }
 await act(async()=>root.render(<PublishedModelDetails selected={{published_version:2,draft:model}} versions={[{version:2,model:{id:'public/a',scopes:[]}}]} />));
 expect([...host.querySelectorAll('a')].find(a=>a.textContent==='查看业务防护关联 ↗')?.parentElement?.textContent).toContain('防护引用：未记录');
 await act(async()=>root.render(<PublishedModelDetails selected={{draft:model}} versions={[]} />));
 expect(host.querySelector('a')).toBeNull();expect(host.textContent).toContain('防护策略引用');
 }finally{await act(async()=>root.unmount());vi.unstubAllEnvs();}
});

it('round-trips JSON-like legal public IDs through the receiving TanStack default parser', async () => {
 const { defaultParseSearch } = await import('@tanstack/react-router');
 const { businessModelPriceUrl, businessModelGuardrailUrl } = await import('../features/model-catalog-page');
 vi.stubEnv('VITE_BUSINESS_ADMIN_URL','https://business.example/base/');
 try {
 for(const model of ['123','0','1e3','true','false','null','qwen3.7-plus','ordinary-model']) {
 for(const href of [businessModelPriceUrl(model),businessModelGuardrailUrl(model)]) {
 const url=new URL(href!);
 const parsed=defaultParseSearch(url.search) as Record<string, unknown>;
 expect(parsed.model).toBe(model);
 expect(typeof parsed.model).toBe('string');
 }
 }
 expect(new URL(businessModelPriceUrl('ordinary-model')!).searchParams.get('model')).toBe('ordinary-model');
 expect(new URL(businessModelPriceUrl('123')!).searchParams.get('model')).toBe('"123"');
 }finally{vi.unstubAllEnvs();}
});

it('limits thinking choices to the real upstream and clears incompatible selections', () => {
 const c = catalogDraftCommand({id:'a', revision:4, draft:{upstream_model:'deepseek-v4.1-flash-1017',thinking_levels:['high','ultra'],thinking_level:'ultra'}});
 const values = {upstream_model:'deepseek-v4.1-flash-1017',thinking_levels:['high','ultra'],thinking_level:'ultra'};
 expect(c.resolveFields?.(values).find(f=>f.key==='thinking_levels')?.options).toContain('ultra');
 const next = c.changeValues!(values,'upstream_model','minimax/minimax-m4');
 expect(next).toMatchObject({thinking_levels:['high'],thinking_level:''});
 expect(c.resolveFields?.(next).find(f=>f.key==='thinking_levels')?.options).not.toContain('none');
 const unknown = c.changeValues!(next,'upstream_model','unknown');
 expect(unknown).toMatchObject({thinking_levels:[],thinking_level:''});
 expect(c.resolveFields?.(unknown).find(f=>f.key==='thinking_level')?.disabled).toBe(true);
 expect(c.changeValues!(values,'thinking_levels',[]).thinking_level).toBe('');
});
it('saves explicit none, omits unset defaults and rejects invalid thinking combinations', () => {
 const c = catalogDraftCommand(undefined,[{id:'p',revision:1,credential_ref:'ref',enabled:false}]);
 const base = {provider_id:'p',upstream_model:'qwen4-max',context_tokens:8192,output_tokens:1024,scopes:[],capabilities:['text'],thinking_levels:['none','high']};
 expect(c.payload({...base,thinking_level:'none'},'').model).toHaveProperty('thinking_level','none');
 expect(c.payload({...base,thinking_level:''},'').model).not.toHaveProperty('thinking_level');
 expect(()=>c.payload({...base,thinking_level:'ultra'},'')).toThrow('默认档位');
 expect(()=>c.payload({...base,thinking_levels:['ultra']},'')).toThrow('当前上游');
 expect(()=>c.payload({...base,capabilities:['text','audio']},'')).toThrow('纯文本');
 expect(c.payload({...base,upstream_model:'unknown',thinking_levels:[]},'').model).not.toHaveProperty('thinking_level');
});
