// @vitest-environment jsdom
import './ui-controls';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { PromptSendDialog } from '../live/prompts/send-dialog';
import { ApiError } from '../live/api';
import { ModelConnections } from '@xinyuzhou/admin-ui/communication';
vi.mock('@xinyuzhou/admin-ui',async original=>({...await original<typeof import('@xinyuzhou/admin-ui')>(),SelectControl:({value,onValueChange,children,...props}:{value:string;onValueChange:(v:string)=>void;children:ReactNode})=><select {...props} value={value} onChange={e=>onValueChange(e.target.value)}>{children}</select>}));
let root:Root,host:HTMLElement;
beforeEach(()=>{(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;sessionStorage.clear();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
async function click(label:string){const button=[...document.querySelectorAll('button')].find(node=>node.textContent===label);expect(button).toBeDefined();await act(async()=>button!.click());}
it('keeps an ambiguous delivery identity across remount and only reads its original record',async()=>{
 const request=vi.fn(async(path:string)=>{if(path==='/prompts/model-connections')return {items:[{id:'m1',name:'模型',enabled:true,json_url:'http://model/json',file_url:'http://model/file'}]};if(path.includes('/send'))throw new ApiError('结果未知',0,'network_error',{},true);if(path.includes('/deliveries/'))return {id:'record-1',status:'received',filename:'prompt.md',error:null};throw new Error(path);});
 const close=vi.fn();const render=()=>root.render(<PromptSendDialog client={{request:request as never}} actor="root" promptId="p1" version={2} format="markdown" mode="template" values={{}} onClose={close}/>);
 await act(async()=>render());const select=document.querySelector<HTMLSelectElement>('select[aria-label="发送目标 Model"]')!;
 await act(async()=>{select.value='m1';select.dispatchEvent(new Event('change',{bubbles:true}));});await click('确认发送');
 expect(request.mock.calls.filter(([path])=>path.includes('/send'))).toHaveLength(1);const operation=sessionStorage.getItem('prompt-delivery:root:p1:2');expect(operation).toBeTruthy();
 await act(async()=>root.unmount());root=createRoot(host);await act(async()=>render());
 expect(document.body.textContent).toContain(operation);expect([...document.querySelectorAll('button')].find(b=>b.textContent==='确认发送')?.disabled).toBe(true);
 await click('查看原发送结果');expect(document.body.textContent).toContain('接收端已确认接收');expect(sessionStorage.getItem('prompt-delivery:root:p1:2')).toBeNull();expect(request.mock.calls.filter(([path])=>path.includes('/send'))).toHaveLength(1);
 await click('取消');expect(close).toHaveBeenCalledOnce();
});
it('protects actual Model edits and allows reverting to the initial value without a discard prompt',async()=>{
 const request=vi.fn(async()=>({items:[]}));const close=vi.fn();await act(async()=>root.render(<ModelConnections actor="root" client={{request:request as never}} creating onClose={close}/>));
 const name=document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
 const set=(value:string)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(name,value);name.dispatchEvent(new Event('input',{bubbles:true}));};
 await act(async()=>set('修改'));await click('取消');expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('有未保存的修改');await click('继续编辑');expect(name.value).toBe('修改');
 await act(async()=>set(''));await click('取消');expect(close).toHaveBeenCalledOnce();expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});
it('does not adopt another administrator’s pending delivery',async()=>{
 sessionStorage.setItem('prompt-delivery:other:p1:2','other-operation');
 const request=vi.fn(async()=>({items:[]}));await act(async()=>root.render(<PromptSendDialog actor="root" client={{request:request as never}} promptId="p1" version={2} format="xml" mode="template" values={{}} onClose={()=>{}}/>));
 expect(document.body.textContent).not.toContain('other-operation');expect(document.body.textContent).not.toContain('查看原发送结果');
});
it('releases a known preflight rejection without leaving an unresolvable delivery lock',async()=>{
 const request=vi.fn(async(path:string)=>{if(path==='/prompts/model-connections')return {items:[{id:'m1',name:'模型',enabled:true,json_url:'http://model/json',file_url:'http://model/file'}]};throw new ApiError('发送凭据尚未配置',503,'credential_unavailable',{},true);});
 await act(async()=>root.render(<PromptSendDialog actor="root" client={{request:request as never}} promptId="p1" version={2} format="markdown" mode="template" values={{}} onClose={()=>{}}/>));
 const select=document.querySelector<HTMLSelectElement>('select[aria-label="发送目标 Model"]')!;await act(async()=>{select.value='m1';select.dispatchEvent(new Event('change',{bubbles:true}));});await click('确认发送');
 expect(document.body.textContent).toContain('发送凭据尚未配置');expect(sessionStorage.getItem('prompt-delivery:root:p1:2')).toBeNull();expect([...document.querySelectorAll('button')].find(b=>b.textContent==='确认发送')?.disabled).toBe(false);
});
