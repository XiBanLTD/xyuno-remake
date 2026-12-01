// @vitest-environment jsdom
import './ui-controls';
import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {taxonomySpec} from '@/live/domains/content/taxonomy';
import {supportsReplay} from '@/live/shared/operations/forms';
import {TaxonomyPage} from '@/live/domains/content/taxonomy-page';
import {isLegacyAllowedRequest} from '@/live/compat/v0/legacy-routes';
vi.mock('@/live/auth/session',()=>({useAdmin:()=>({token:'t',profile:{role:'superadmin'},target:{id:'local',version:'v1'}})}));
vi.mock('@tanstack/react-router',()=>({useRouter:()=>undefined}));
vi.mock('sonner',()=>({toast:{error:vi.fn(),dismiss:vi.fn()}}));
const item={id:'cat1',kind:'category',name:'现代',aliases:['都市'],scope:'character',enabled:true,create_visible:true,discover_visible:false,create_order:2,discover_order:8,revision:4};
let host:HTMLDivElement,root:Root,writes:RequestInit[],fail:'unknown'|'conflict'|undefined;
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});writes=[];fail=undefined;
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{if(init.method!=='GET'){writes.push(init);if(fail==='unknown'){fail=undefined;throw new Error('lost');}if(fail==='conflict')return Response.json({error:{code:'revision_conflict',message:'词条已更新'}},{status:409});return Response.json({item});}return Response.json({items:[item],can_write:true});}));
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const click=async(text:string)=>act(async()=>{const button=[...document.querySelectorAll('button')].find(x=>x.textContent===text);if(!button)throw Error('Missing '+text);button.click();});
const fill=async(name:string,value:string)=>act(async()=>{const input=[...document.querySelectorAll('label')].find(x=>x.textContent?.includes(name))?.querySelector('input') as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});
const submit=()=>act(async()=>{document.querySelector('form#live-action')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
test('form keeps revision and independent surfaces; scope and exact legacy/replay routes',()=>{
 const spec=taxonomySpec('category',item);expect(spec.body(spec.initial)).toEqual({kind:'category',name:'现代',aliases:['都市'],scope:'character',enabled:true,create_visible:true,discover_visible:false,create_order:2,discover_order:8,revision:4});
});
test('validates word limits and order; exact v0 routes stay isolated',()=>{
 const spec=taxonomySpec('category',item);expect(spec.fields.find(x=>x.key==='scope')?.options).toEqual([['character','角色卡']]);
 expect(()=>spec.validate!({...spec.body(spec.initial),create_order:-1})).toThrow();expect(()=>spec.validate!({...spec.body(spec.initial),aliases:['a'.repeat(31)]})).toThrow();
 expect(supportsReplay('POST','product/taxonomy')).toBe(true);expect(supportsReplay('PATCH','product/taxonomy/cat1')).toBe(true);
 for(const method of ['GET','POST'])expect(isLegacyAllowedRequest(method,'product/taxonomy')).toBe(true);
 expect(isLegacyAllowedRequest('PATCH','product/taxonomy/cat1')).toBe(true);expect(isLegacyAllowedRequest('DELETE','product/taxonomy/cat1')).toBe(false);expect(isLegacyAllowedRequest('POST','product/taxonomy/cat1')).toBe(false);
});
test('dialog compares actual payload and preserves input through continue/discard and reopen',async()=>{
 await act(async()=>root.render(<TaxonomyPage kind="category"/>));await click('编辑');await click('取消');expect(document.querySelector('[role=dialog]')).toBeNull();
 await click('编辑');await fill('名称','未来');await click('取消');expect(document.querySelector('[role=alertdialog]')?.textContent).toContain('有未保存的修改');await click('继续编辑');expect(document.querySelector('[role=dialog] input')?.getAttribute('value')).toBe('未来');
 await fill('名称','现代');await click('取消');expect(document.querySelector('[role=dialog]')).toBeNull();
 await click('编辑');await fill('名称','未来');await click('取消');await click('放弃修改');await click('编辑');expect(document.querySelector('[role=dialog] input')?.getAttribute('value')).toBe('现代');
});
test('lost response locks closing and retries unchanged original key; conflict requires refresh',async()=>{
 await act(async()=>root.render(<TaxonomyPage kind="category"/>));await click('编辑');await fill('名称','未来');fail='unknown';await submit();await click('取消');expect(document.querySelector('[role=dialog]')).not.toBeNull();expect(document.querySelector('[role=dialog] input')?.hasAttribute('disabled')).toBe(true);await click('重试原请求');expect(writes).toHaveLength(2);expect(writes[0].headers).toEqual(writes[1].headers);expect(writes[0].body).toEqual(writes[1].body);
 await click('编辑');await fill('名称','未来');fail='conflict';await submit();expect(document.querySelector('[role=dialog]')?.textContent).toContain('刷新并核对');expect([...document.querySelectorAll('button')].find(x=>x.textContent==='保存修改')?.disabled).toBe(true);
});
