// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { ApiError } from '../live/infra/api';
import { ModelConnections, ModelEditor } from '@xinyuzhou/admin-ui/communication';
const prompt={id:'p1',name:'平台已发布方案',versions:[2,1]};
const caller={id:'m1',name:'模型调用方',prompt_ids:['p1'],enabled:true,revision:1,has_credential:true,updated_at:'2026-11-27T00:00:00Z'};
let root:Root,host:HTMLElement;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);sessionStorage.clear();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
async function click(label:string){const button=[...document.querySelectorAll('button')].find(node=>node.textContent===label);expect(button).toBeDefined();await act(async()=>button!.click());}
async function configure(){const name=document.querySelector<HTMLInputElement>('[role="dialog"] input')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(name,'模型调用方');name.dispatchEvent(new Event('input',{bubbles:true}));});await act(async()=>document.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());}
it('preserves an ambiguous create identity and only looks up its original result after remount',async()=>{
 const request=vi.fn(async(path:string,body?:unknown)=>{if(path.endsWith('/prompts'))return {items:[prompt]};if(path.includes('/requests/'))return caller;if(body)throw new ApiError('结果未知',0,'network_error',{},true);throw new Error(path);});
 const close=vi.fn(),client={request:request as never};const render=()=>root.render(<ModelConnections actor="root" client={client} creating onClose={close}/>);
 await act(async()=>render());await configure();await click('保存调用方配置');const pending=JSON.parse(sessionStorage.getItem('model-caller-configuration:root:new')!);expect(pending.operation_id).toBeTruthy();
 await act(async()=>root.unmount());root=createRoot(host);await act(async()=>render());expect(document.body.textContent).toContain(pending.operation_id);expect([...document.querySelectorAll('button')].find(button=>button.textContent==='保存调用方配置')?.disabled).toBe(true);
 await click('查看原保存结果');expect(document.body.textContent).toContain('凭据不会再次返回');expect(document.querySelector('[aria-label="一次性调用方 Bearer"]')).toBeNull();expect(request.mock.calls.filter(([,body])=>!!body)).toHaveLength(1);expect(sessionStorage.getItem('model-caller-configuration:root:new')).toBeNull();
 await click('完成');expect(close).toHaveBeenCalledOnce();
});
it('protects changed caller fields and closes directly after reverting to the initial value',async()=>{
 const request=vi.fn(async()=>({items:[prompt]}));const close=vi.fn();await act(async()=>root.render(<ModelConnections actor="root" client={{request:request as never}} creating onClose={close}/>));
 const name=document.querySelector<HTMLInputElement>('[role="dialog"] input')!;const set=(value:string)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(name,value);name.dispatchEvent(new Event('input',{bubbles:true}));};
 await act(async()=>set('修改'));await click('取消');expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('有未保存的修改');await click('继续编辑');expect(name.value).toBe('修改');await act(async()=>set(''));await click('取消');expect(close).toHaveBeenCalledOnce();
});
it('does not adopt another administrator’s pending caller operation',async()=>{
 sessionStorage.setItem('model-caller-configuration:other:new',JSON.stringify({operation_id:'other-operation'}));const request=vi.fn(async()=>({items:[prompt]}));await act(async()=>root.render(<ModelConnections actor="root" client={{request:request as never}} creating onClose={()=>{}}/>));expect(document.body.textContent).not.toContain('other-operation');expect(document.body.textContent).not.toContain('查看原保存结果');
});
it('keeps input and releases a definite preflight rejection',async()=>{
 const request=vi.fn(async(path:string,body?:unknown)=>{if(!body)return {items:[prompt]};throw new ApiError('凭据服务尚未配置',503,'credential_unavailable',{},true);});await act(async()=>root.render(<ModelConnections actor="root" client={{request:request as never}} creating onClose={()=>{}}/>));await configure();await click('保存调用方配置');expect(document.body.textContent).toContain('凭据服务尚未配置');expect(sessionStorage.getItem('model-caller-configuration:root:new')).toBeNull();expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('模型调用方');
});
it('shows a newly issued caller token once without persisting it in browser storage',async()=>{
 const token='caller-one-time-test-secret';const request=vi.fn(async(path:string,body?:unknown)=>body?{...caller,token}:{items:[prompt]});const close=vi.fn();await act(async()=>root.render(<ModelConnections actor="root" client={{request:request as never}} creating onClose={close}/>));await configure();await click('保存调用方配置');expect(document.querySelector<HTMLInputElement>('[aria-label="一次性调用方 Bearer"]')?.value).toBe(token);await click('接入说明查看读取接口与 curl 示例展开');expect(document.body.textContent).toContain('/integrations/v1/prompts/p1/versions/2');expect(JSON.stringify({...sessionStorage})).not.toContain(token);expect(request.mock.calls.find(([,body])=>!!body)?.[1]).toMatchObject({prompt_ids:['p1'],enabled:true});await click('我已保存凭据');expect(close).toHaveBeenCalledOnce();
});

it('rotates an unchanged caller only after the explicit action and keeps the new token ephemeral',async()=>{
 const request=vi.fn(async(path:string,body?:unknown)=>body?{...caller,revision:2,token:'rotated-token'}:{items:[prompt]});const saved=vi.fn();await act(async()=>root.render(<ModelEditor actor="root" client={{request:request as never}} initial={caller} onClose={()=>{}} onSaved={saved}/>));expect(request.mock.calls.every(([,body])=>!body)).toBe(true);await click('轮换调用方凭据');expect(request.mock.calls.filter(([,body])=>!!body)).toHaveLength(1);expect(request.mock.calls.find(([path])=>path.endsWith('/rotate'))?.[1]).toMatchObject({revision:1,operation_id:expect.any(String)});expect(document.querySelector<HTMLInputElement>('[aria-label="一次性调用方 Bearer"]')?.value).toBe('rotated-token');expect(JSON.stringify({...sessionStorage})).not.toContain('rotated-token');await click('我已保存凭据');expect(saved).toHaveBeenCalledOnce();
});
it('keeps legacy outbound configurations read-only without creating inbound permissions',async()=>{
 const request=vi.fn();await act(async()=>root.render(<ModelEditor actor="root" client={{request:request as never}} initial={{...caller,legacy:true,prompt_ids:undefined,json_url:'http://legacy/json',file_url:'http://legacy/file'}} onClose={()=>{}} onSaved={()=>{}}/>));expect(request).not.toHaveBeenCalled();expect(document.body.textContent).toContain('原出站凭据不具备第三方读取');expect(document.body.textContent).not.toContain('轮换调用方凭据');
});

it('keeps integration examples collapsed and does not treat reading help as a configuration change',async()=>{
 const request=vi.fn(async()=>({items:[prompt]}));const close=vi.fn();await act(async()=>root.render(<ModelConnections actor="root" client={{request:request as never}} creating onClose={close}/>));
 expect(document.querySelector('[aria-label="第三方读取调用示例"]')).toBeNull();
 await click('接入说明查看读取接口与 curl 示例展开');expect(document.querySelector('[aria-label="第三方读取调用示例"]')).not.toBeNull();
 await click('接入说明查看读取接口与 curl 示例收起');expect(document.querySelector('[aria-label="第三方读取调用示例"]')).toBeNull();
 await click('取消');expect(close).toHaveBeenCalledOnce();expect(request.mock.calls).toHaveLength(1);
});
