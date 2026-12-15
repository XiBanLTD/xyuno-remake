// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { Manager } from '@xinyuzhou/admin-ui/communication';
import { AdminClient } from '@xinyuzhou/admin-ui/communication/client';
vi.mock('sonner',()=>({toast:{error:vi.fn(),dismiss:vi.fn()}}));
const clients=Array.from({length:23},(_,i)=>({id:'c'+i,address:'192.168.1.'+(i+1),description:'Client '+(i+1),port:18443,control_version:1,updated_at:'2026-11-27T00:00:00Z',status:'draft',diagnostics:[],certificates:[],links:[],runs:[],authentication:{status:'pending',message:''}}));
const models=Array.from({length:24},(_,i)=>({id:'m'+i,name:'Model '+(i+1),prompt_ids:['p1'],revision:1,enabled:i%2===0,updated_at:'2026-11-27T00:00:00Z',timeout_ms:30000,has_credential:true}));
let root:Root,host:HTMLDivElement;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);sessionStorage.clear();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
function fixture(failModels=false){
 const client=new AdminClient('/api','test');
 const clientRead=vi.spyOn(client,'request').mockImplementation(async path=>{if(path.endsWith('/capabilities'))return {diagnostics:false} as never;const url=new URL(path,'http://local');const term=url.searchParams.get('q')?.toLowerCase()??'';const filtered=clients.filter(item=>[item.address,item.description].some(value=>value.toLowerCase().includes(term)));const page=Number(url.searchParams.get('page'));const size=Number(url.searchParams.get('page_size'));return {items:filtered.slice((page-1)*size,page*size),total:filtered.length,page,page_size:size} as never;});
 const modelRead=vi.fn(async(path:string)=>{if(path.endsWith('/prompts'))return {items:[{id:'p1',name:'已发布Prompt',versions:[1]}]};if(failModels)throw new Error('Model API 不可用');return {items:models};});
 const modelClient={request:modelRead as never};
 return {clientRead,modelRead,render:()=>root.render(<Manager client={client} actor="test-admin" app="business" modelClient={modelClient}/>)};
}
async function click(name:string){const button=[...document.querySelectorAll<HTMLButtonElement>('button')].find(node=>node.textContent?.trim()===name||node.getAttribute('aria-label')===name);expect(button).toBeDefined();await act(async()=>button!.click());}
const rowNames=()=>[...host.querySelectorAll('table tbody tr')].map(row=>row.querySelector('td:nth-child(2) button')?.textContent ?? row.querySelector('td:nth-child(2)')?.textContent);
it('uses one table and one exact global page across the Client/Model boundary',async()=>{
 const f=fixture();await act(async()=>f.render());expect(host.querySelectorAll('table')).toHaveLength(1);expect(rowNames()).toEqual(clients.slice(0,10).map(item=>item.address));expect(host.textContent).toContain('共 47 条');expect(host.textContent).not.toContain('Model 1');
 await click('下一页');expect(rowNames()).toEqual(clients.slice(10,20).map(item=>item.address));
 await click('下一页');expect(rowNames()).toEqual([...clients.slice(20).map(item=>item.address),...models.slice(0,7).map(item=>item.name)]);
 await click('下一页');expect(rowNames()).toEqual(models.slice(7,17).map(item=>item.name));
 await click('下一页');expect(rowNames()).toEqual(models.slice(17).map(item=>item.name));expect(f.clientRead.mock.calls.some(([path])=>path.includes('page=5')&&path.includes('page_size=10'))).toBe(true);
});
it('searches the full Model source and refreshes both sources from the shared toolbar',async()=>{
 const f=fixture();await act(async()=>f.render());const input=host.querySelector<HTMLInputElement>('[aria-label="搜索服务"]')!;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'Model 24');input.dispatchEvent(new Event('input',{bubbles:true}));});
 expect(rowNames()).toEqual(['Model 24']);expect(host.textContent).toContain('共 1 条');expect(f.clientRead.mock.calls.some(([path])=>path.includes('q=Model+24'))).toBe(true);
 const modelCalls=f.modelRead.mock.calls.length,clientCalls=f.clientRead.mock.calls.length;await click('刷新');expect(f.modelRead.mock.calls.length).toBeGreaterThan(modelCalls);expect(f.clientRead.mock.calls.length).toBeGreaterThan(clientCalls);
 await click('编辑 Model');expect(document.querySelector('[role="dialog"]')?.textContent).toContain('启用状态');expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('Model 24');
});
it('filters a complete source by category',async()=>{
 const f=fixture();await act(async()=>f.render());await click('筛选服务类别，全部');const modelLabel=[...document.querySelectorAll('label')].find(label=>label.textContent==='Model')!;await act(async()=>modelLabel.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
 expect(rowNames()).toEqual(models.slice(0,10).map(item=>item.name));expect(host.textContent).toContain('共 24 条');await click('下一页');expect(rowNames()).toEqual(models.slice(10,20).map(item=>item.name));await click('下一页');expect(rowNames()).toEqual(models.slice(20).map(item=>item.name));
});
it('filters the full Model source by enabled state without including Client rows',async()=>{
 const f=fixture();await act(async()=>f.render());await click('筛选服务状态，全部');expect([...document.querySelectorAll('label')].map(label=>label.textContent)).toContain('Model · 已启用');const enabledLabel=[...document.querySelectorAll('label')].find(label=>label.textContent?.trim()==='Model · 已启用')!;await act(async()=>enabledLabel.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
 expect(rowNames()).toEqual(models.filter(item=>item.enabled).slice(0,10).map(item=>item.name));expect(host.textContent).toContain('共 12 条');await click('下一页');expect(rowNames()).toEqual(models.filter(item=>item.enabled).slice(10).map(item=>item.name));
});
it('does not show a partial combined total when either source fails',async()=>{
 const f=fixture(true);await act(async()=>f.render());expect(host.textContent).not.toContain('Model API 不可用');expect(toast.error).toHaveBeenCalledWith('读取服务配置失败',expect.objectContaining({description:'Model API 不可用'}));expect(host.textContent).not.toContain('共 23 条');expect(host.querySelector('table tbody')?.textContent).not.toContain('192.168');
});
