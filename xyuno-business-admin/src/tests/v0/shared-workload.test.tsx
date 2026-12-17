// @vitest-environment jsdom
import '../ui-controls';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
const state = vi.hoisted(() => ({ version:'v0', request:vi.fn(), accounts:vi.fn(), query:{} as Record<string,string>, paths:[] as string[] }));
vi.mock('@/live/infra/target',()=>({getActiveTarget:()=>({version:state.version})}));
vi.mock('@/live/auth/session',()=>({useAdmin:()=>({token:'old-token'})}));
vi.mock('@/live/infra/api',async original=>({...await original<typeof import('@/live/infra/api')>(),adminRequest:state.request}));
vi.mock('@/live/domains/accounts/admin-accounts-api',()=>({accountsRequest:state.accounts}));
vi.mock('@/live/infra/query',()=>({useQuery:()=>[state.query,vi.fn()]}));
vi.mock('@/live/domains/workflows/shared',async original=>({...await original<typeof import('@/live/domains/workflows/shared')>(),useResource:(path:string)=>{state.paths.push(path);return {page:undefined,loading:false,error:'',refresh:vi.fn()};}}));
vi.mock('sonner',()=>({toast:{error:vi.fn(),dismiss:vi.fn()}}));
import { useAdminDirectory } from '@/live/domains/workload/directory';
import { WorkloadPage } from '@/live/domains/workload/page';
import { isLegacyAllowedRequest } from '@/live/compat/v0/legacy-routes';
let host:HTMLDivElement, root:Root;
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});state.version='v0';state.query={};state.paths=[];state.request.mockReset();state.accounts.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
function Directory(){const d=useAdminDirectory(['old-1','old-2']);return <p>{d.label('old-1')}|{d.label('old-2')}|{String(d.known.get('old-2')?.disabled)}|{String(d.failed)}</p>;}
test('v0 workload resolves legacy names including disabled history in one scoped old request, never the v1 directory',async()=>{
 state.request.mockResolvedValue({items:[{id:'old-1',name:'旧审核员',role:'admin',tenant_id:'old-tenant'},{id:'old-2',name:'已停用人员',role:'admin',tenant_id:'old-tenant',disabled:true}]});
 await act(async()=>root.render(<Directory/>));
 expect(host.textContent).toBe('旧审核员|已停用人员|true|false');expect(state.request).toHaveBeenCalledTimes(1);expect(state.request).toHaveBeenCalledWith('old-token','product/reviewers/directory');expect(state.accounts).not.toHaveBeenCalled();
});
test('directory failure preserves identity labels and exposes failure rather than inventing names',async()=>{
 state.request.mockRejectedValue(new Error('old directory unavailable'));await act(async()=>root.render(<Directory/>));expect(host.textContent).toBe('old-1|old-2|undefined|true');expect(state.accounts).not.toHaveBeenCalled();
});
test('shared workload offers only old configured sources and does not turn a v1 source URL into all-source statistics',async()=>{
 state.query={source:'publication'};await act(async()=>root.render(<WorkloadPage allowedSources={['creator','report']}/>));
 await act(async()=>{(host.querySelector('[aria-label="来源"]') as HTMLButtonElement).click();});
 const options=[...document.querySelectorAll('[role="option"]')].map(o=>o.textContent);
 expect(host.textContent).not.toContain('创作者与举报处理工单');
 await act(async()=>{(host.querySelector('[aria-label="工作量操作与统计的指标说明"]') as HTMLButtonElement).click();});
 expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('创作者与举报处理工单');expect(state.paths.every(path=>path.includes('source=publication'))).toBe(true);
 expect(options).toEqual(['全部来源','创作者申请','举报处理']);
});
test('v0 exact GET statistics and directory paths are allowed while arbitrary depth, writes, and foreign directory stay blocked',()=>{
 for(const path of ['product/work-orders/workbench','product/work-orders/workload?source=creator','product/work-orders/workload/old-1?from=2026-11-01','product/reviewers/directory','product/accounts/export'])expect(isLegacyAllowedRequest('GET',path),path).toBe(true);
 expect(isLegacyAllowedRequest('POST','product/accounts/batch-suspend')).toBe(true);
 for(const path of ['product/work-orders/workload/old-1/more','product/reviewers/directory/old-1','product/work-orders/workbench/trend'])expect(isLegacyAllowedRequest('GET',path),path).toBe(false);
 expect(isLegacyAllowedRequest('PATCH','product/accounts/batch-suspend')).toBe(false);expect(isLegacyAllowedRequest('POST','product/reviewers/directory')).toBe(false);
});
