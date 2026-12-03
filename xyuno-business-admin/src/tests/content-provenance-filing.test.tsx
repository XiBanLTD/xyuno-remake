// @vitest-environment jsdom
import './ui-controls';
import {chooseSelect} from './ui-controls';
import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {beforeEach,afterEach,expect,test,vi} from 'vitest';
import {FilingSettingsDialog} from '@/live/domains/content-provenance/filing-settings';
import {ApiError} from '@/live/infra/api';
const state=vi.hoisted(()=>({request:vi.fn(),refresh:vi.fn(),close:vi.fn(),saved:vi.fn()}));
vi.mock('@/live/auth/session',()=>({useAdmin:()=>({token:'token'})}));
vi.mock('@/live/infra/resource',()=>({useResourceRead:()=>({data:{items:[{tenant_id:'tenant-a',model:'model-a',status:'not_recorded',revision:0}]},loading:false,refresh:state.refresh})}));
vi.mock('@/live/infra/api',async()=>({...await vi.importActual('@/live/infra/api'),adminRequest:state.request}));
let host:HTMLDivElement,root:Root;
beforeEach(async()=>{vi.clearAllMocks();state.request.mockReset();Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root.render(<FilingSettingsDialog onClose={state.close} onSaved={state.saved}/>));});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
const click=async(text:string)=>act(async()=>{[...document.querySelectorAll('button')].find(b=>b.textContent===text)!.click();});
const choose=async(status:string)=>chooseSelect(document.querySelector('[aria-label="备案状态配置"]')!,status);
const escape=async()=>act(async()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));});
test('unchanged closes directly; changed status supports continue/discard and reverted value closes without warning',async()=>{
 await escape();expect(state.close).toHaveBeenCalledOnce();state.close.mockClear();
 await choose('algorithm_filed');await escape();expect(state.close).not.toHaveBeenCalled();expect(document.body.textContent).toContain('有未保存的修改');
 await click('继续编辑');expect(document.querySelector('[aria-label="备案状态配置"]')?.textContent).toContain('已完成算法备案');
 await choose('not_recorded');await escape();expect(state.close).toHaveBeenCalledOnce();state.close.mockClear();
 await choose('filing_pending');await escape();await click('放弃修改');expect(state.close).toHaveBeenCalledOnce();
});
test('save sends tenant/model/status/revision; unknown outcome blocks closing until a read confirms the write',async()=>{
 await choose('filing_failed');state.request.mockRejectedValueOnce(new ApiError('未收到响应',0,'network_error',{},true));
 await click('保存备案配置');expect(state.request).toHaveBeenCalledWith('token','product/content-provenance/filing-settings','PUT',{tenant_id:'tenant-a',model:'model-a',status:'filing_failed',revision:0});
 await escape();expect(state.close).not.toHaveBeenCalled();expect(document.querySelector('[role="alertdialog"]')).toBeNull();
 state.request.mockResolvedValueOnce({items:[{tenant_id:'tenant-a',model:'model-a',status:'filing_failed',revision:1}]});
 await click('核对保存结果');expect(state.saved).toHaveBeenCalledOnce();expect(state.request).toHaveBeenLastCalledWith('token','product/content-provenance/filing-settings');
});
test('in-flight save prevents closing and closes through business success',async()=>{
 let done!:(value:object)=>void;state.request.mockImplementationOnce(()=>new Promise(resolve=>{done=resolve;}));await choose('algorithm_filed');await click('保存备案配置');await escape();expect(state.close).not.toHaveBeenCalled();await act(async()=>done({revision:1}));expect(state.saved).toHaveBeenCalledOnce();
});
