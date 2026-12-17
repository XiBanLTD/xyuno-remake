// @vitest-environment jsdom
import { presetRange } from '@xinyuzhou/admin-ui/date-picker';
import {act,StrictMode} from 'react';
import {toast, type Action} from 'sonner';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {ContentProvenancePage} from '@/live/domains/content-provenance/page';
vi.mock('sonner',()=>({toast:{error:vi.fn(),warning:vi.fn(),dismiss:vi.fn()}}));
const state=vi.hoisted(()=>({demo:false,readLoading:false,readMissing:false,readError:'',request:vi.fn(),refresh:vi.fn(),reads:[] as string[],history:[] as Record<string,unknown>[],records:[] as Record<string,unknown>[],detail:null as Record<string,unknown>|null}));
vi.mock('@/live/auth/session',()=>({useAdmin:()=>({token:'test-token',target:{version:'v1'}})}));
vi.mock('@/live/security-audit-data',()=>({useAuditDemo:()=>state.demo,setAuditDemo:vi.fn()}));
vi.mock('@/live/infra/resource',()=>({useResourceRead:(path:string)=>{state.reads.push(path);return {data:state.readLoading||state.readMissing?undefined:path.endsWith('/settings')?{configured:false,producer_name:'南京芯伴智能科技有限公司'}:path.includes('/records/')?state.detail:path.includes('/records?')?{items:state.records,total:state.records.length}:path.includes('/verifications/')?state.detail:path.includes('/verifications?')?{items:state.history,total:state.history.length}:undefined,loading:state.readLoading,error:state.readError||undefined,refresh:state.refresh};}}));
vi.mock('@/live/infra/api',async()=>({...await vi.importActual('@/live/infra/api'),adminRequest:state.request}));
let host:HTMLDivElement,root:Root;
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});host=document.createElement('div');document.body.append(host);root=createRoot(host);state.demo=false;state.readLoading=false;state.readMissing=false;state.readError='';vi.mocked(toast.error).mockClear();state.request.mockReset();state.refresh.mockReset();state.reads=[];state.history=[];state.records=[];state.detail=null;});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
const click=(text:string)=>{const button=Array.from(document.body.querySelectorAll('button')).find(b=>b.textContent===text)!;button.click();};
test('真实核验发送实际文件字节并保留缺标识结果',async()=>{
  state.request.mockResolvedValue({status:'missing_metadata',metadata:null,matches:[],artifact_hash:'hash',verification:'文件自述标识不等于可信来源。'});
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  const submit=[...document.body.querySelectorAll('button')].find(button=>button.textContent==='开始核验')!;
  expect(submit.disabled).toBe(true);expect(submit.closest('[data-slot="dialog-footer"]')).not.toBeNull();
  expect(submit.form).toBe(input.form);
  Object.defineProperty(input,'files',{value:[new File(['hello'],'probe.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(state.request).toHaveBeenCalledWith('test-token','product/content-provenance/inspect','POST',expect.objectContaining({file_name:'probe.json',mime_type:'application/json',content_base64:'aGVsbG8=',request_id:expect.any(String)}),expect.any(String));
  expect(document.body.textContent).toContain('缺少溯源标识');expect(document.body.textContent).not.toContain('验证成功');
  const dialog=document.querySelector('[role=dialog]')!;
  expect(dialog.querySelector('[data-slot=dialog-title]')?.textContent).toBe('核验结果');
  expect(dialog.querySelector('input[type=file]')).toBeNull();
  for(const text of ['核对文件标识与留存记录','核验文件','继续核验其他文件','再次核验此文件','开始核验'])expect(dialog.textContent).not.toContain(text);
  expect(dialog.querySelector('[aria-label=核验结果]')).not.toBeNull();
});
test('旧演示偏好不会阻止真实核验入口',async()=>{
 state.demo=true;await act(async()=>root.render(<ContentProvenancePage inspect/>));
 await act(async()=>click('发起文件核验'));
 expect(document.body.textContent).not.toContain('演示数据');
 expect((document.body.querySelector('input[type=file]') as HTMLInputElement).disabled).toBe(false);
 expect(state.reads.some(path=>path.includes('/verifications?'))).toBe(true);
});
test('超限文件拒绝请求并保留所选文件',async()=>{
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const file=new File(['hello'],'large.txt',{type:'text/plain'});Object.defineProperty(file,'size',{value:5*1024*1024+1});
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;Object.defineProperty(input,'files',{value:[file]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>click('开始核验'));
  expect(document.body.textContent).toContain('请选择不超过 5 MB');expect(document.body.textContent).toContain('large.txt');expect(state.request).not.toHaveBeenCalled();
});
test('核验失败保留所选文件并显示真实错误',async()=>{
  state.request.mockRejectedValue(new Error('没有生成溯源读取权限。'));
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'probe.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  await vi.waitFor(()=>expect(document.body.textContent).toContain('没有生成溯源读取权限。')); expect(document.body.textContent).toContain('probe.json');
  expect(document.body.querySelector('[aria-label="核验结果"]')).toBeNull();
});
test('完成后关闭并重新发起核验使用干净表单和新请求身份',async()=>{
  state.request.mockResolvedValue({id:'verification-one',status:'missing_metadata',metadata:null,matches:[],created_at:'2026-12-02T04:00:00Z'});
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'repeat.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  await act(async()=>click('完成'));
  await act(async()=>click('发起文件核验'));
  expect(document.body.querySelector('[aria-label=核验结果]')).toBeNull();
  expect(document.body.textContent).toContain('未选择文件');
  const nextInput=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(nextInput,'files',{value:[new File(['{}'],'repeat.json',{type:'application/json'})]});
  await act(async()=>nextInput.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(state.request.mock.calls).toHaveLength(2);
  expect(state.request.mock.calls[0][3].request_id).not.toBe(state.request.mock.calls[1][3].request_id);
  await act(async()=>click('完成'));
  expect(document.querySelector('[role=dialog]')).toBeNull();expect(document.body.textContent).toContain('核验记录');
});
test('系统结果未知时重试沿用同请求身份并保护文件',async()=>{
  const {ApiError}=await import('@/live/infra/api');
  state.request.mockRejectedValueOnce(new ApiError('系统暂不可用',503,'service_unavailable',{},true)).mockResolvedValueOnce({id:'recovered',status:'missing_metadata',metadata:null,matches:[]});
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'unknown.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(document.body.textContent).toContain('结果尚未确认');expect(input.disabled).toBe(true);expect(document.body.querySelector('[aria-label="核验结果"]')).toBeNull();
  const retry=[...document.body.querySelectorAll('button')].find(button=>button.textContent==='重试本次核验')!;
  expect(retry.closest('[data-slot="dialog-footer"]')).not.toBeNull();expect(retry.disabled).toBe(false);
  expect([...document.body.querySelectorAll('button')].find(button=>button.textContent==='取消')?.disabled).toBe(true);
  await act(async()=>{click('重试本次核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(state.request.mock.calls[0][3].request_id).toBe(state.request.mock.calls[1][3].request_id);
  expect(state.request.mock.calls[0][4]).toBe(state.request.mock.calls[1][4]);
  expect(document.body.querySelector('[aria-label=核验结果]')).not.toBeNull();expect(document.body.textContent).not.toContain('结果尚未确认');
});

test('历史记录可读取并重看保存快照，不重新提交核验',async()=>{
  const saved={id:'saved-one',status:'invalid_file',file_name:'historic.json',file_hash:'persisted-file-hash',actor_id:'operator-one',created_at:'2026-12-02T04:00:00Z',metadata:null,matches:[],error_message:'保存时的格式校验说明'};
  state.history=[saved];state.detail=saved;
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('查看结果'));
  expect(state.reads).toContain('product/content-provenance/verifications/saved-one');
  expect(document.body.textContent).toContain('核验结果详情');expect(document.body.textContent).toContain('保存时的格式校验说明');expect(document.body.textContent).toContain('persisted-file-hash');
  expect(state.request).not.toHaveBeenCalled();
});

test('技术账号昵称在列表、详情与重新打开后保持一致，真实姓名优先',async()=>{
  const saved={id:'nickname-record',status:'missing_metadata',file_name:'saved.txt',actor_id:'local-rehearsal-verifier',metadata:null,matches:[]};
  state.history=[saved,{...saved,id:'root-record',actor_id:'root'},{...saved,id:'named-record',actor_name:'林小满'}];state.detail=saved;
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  const actorCells=()=>{const index=[...host.querySelectorAll('thead th')].findIndex(cell=>cell.textContent?.includes('操作者'));return [...host.querySelectorAll('tbody tr')].map(row=>row.querySelectorAll('td')[index]?.textContent);};
  const [nickname,rootNickname,realName]=actorCells();
  expect(nickname).toMatch(/^[\u4e00-\u9fff]+\d{4}$/);expect(rootNickname).not.toBe(nickname);expect(realName).toBe('林小满');
  expect(host.textContent).not.toContain('local-rehearsal-verifier');expect(host.textContent).not.toContain('演练核验');
  await act(async()=>click('查看结果'));
  expect(document.querySelector('[role=dialog]')?.textContent).toContain(nickname);
  await act(async()=>click('关闭'));
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  expect(actorCells()[0]).toBe(nickname);
});


const fillUser = (value:string) => act(async()=>{
  const input=document.body.querySelector('input[placeholder="手机号 / 邮箱 / 用户ID / 昵称"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);
  input.dispatchEvent(new Event('input',{bubbles:true}));
});
test('台账只提交统一用户查询，保留日期与类型，重置清空查询',async()=>{
 await act(async()=>root.render(<ContentProvenancePage/>));
 expect(document.body.querySelectorAll('input[placeholder="手机号 / 邮箱 / 用户ID / 昵称"]')).toHaveLength(1);
 for(const label of ['记录编号','生成编号','用户编号'])expect([...document.body.querySelectorAll('label')].some(node=>node.textContent===label)).toBe(false);
 await fillUser('  Alice@example.test  ');await act(async()=>click('查询'));
 const path=state.reads.filter(path=>path.includes('/records?')).at(-1)!;
 const params=new URL(path,'http://localhost').searchParams;
 expect(params.get('user_query')).toBe('Alice@example.test');
 for(const legacy of ['q','user_id'])expect(params.has(legacy)).toBe(false);
 expect(params.get('produce_id')).toBe('');
 expect(params.get('page')).toBe('1');expect(params.has('start_date')).toBe(true);expect(params.has('content_type')).toBe(true);
 await act(async()=>click('重置'));
 expect(new URL(state.reads.filter(path=>path.includes('/records?')).at(-1)!,'http://localhost').searchParams.get('user_query')).toBe('');
});
test('核验入口在表格工具栏，空弹窗可关闭并干净重新打开',async()=>{
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  expect(document.body.querySelector('input[type=file]')).toBeNull();
  const toolbar=document.body.querySelector('[aria-label="筛选与操作"]')!;
  expect(toolbar.textContent).toContain('发起文件核验');
  await act(async()=>click('发起文件核验'));
  await act(async()=>click('取消'));
  expect(document.body.querySelector('[role=dialog]')).toBeNull();
  expect(document.body.textContent).not.toContain('有未保存的修改');
  await act(async()=>click('发起文件核验'));
  expect(document.body.textContent).toContain('未选择文件');
});
test('选文件关闭统一确认，继续保留输入，放弃后重新打开干净',async()=>{
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'draft.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>click('取消'));
  expect(document.body.textContent).toContain('有未保存的修改，关闭后将放弃这些修改。');
  await act(async()=>click('继续编辑'));
  expect(document.body.textContent).toContain('draft.json');
  await act(async()=>click('取消'));
  await act(async()=>click('放弃修改'));
  expect(document.body.querySelector('[role=dialog]')).toBeNull();
  await act(async()=>click('发起文件核验'));
  expect(document.body.textContent).toContain('未选择文件');expect(document.body.textContent).not.toContain('draft.json');
});
test('清除选中文件后不再提示修改，终态完成可直接关闭且历史保留',async()=>{
  state.history=[{id:'history-preserved',file_name:'saved.json',status:'invalid_file'}];
  state.request.mockResolvedValue({id:'saved-result',status:'invalid_file',error_message:'已保存格式结论',matches:[]});
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  let input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'selected.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>click('清除文件'));
  await act(async()=>click('取消'));
  expect(document.body.querySelector('[role=alertdialog]')).toBeNull();expect(document.body.querySelector('[role=dialog]')).toBeNull();
  await act(async()=>click('发起文件核验'));
  input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'selected.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(document.body.textContent).toContain('已保存格式结论');
  await act(async()=>click('完成'));
  expect(document.body.querySelector('[role=dialog]')).toBeNull();expect(document.body.querySelector('[role=alertdialog]')).toBeNull();
  expect(document.body.textContent).toContain('saved.json');
});
test('提交中及结果未知阻止取消和Esc，确认终态后可关闭',async()=>{
  const {ApiError}=await import('@/live/infra/api');
  let rejectRequest!:(error:Error)=>void;
  state.request.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{rejectRequest=reject;})).mockRejectedValueOnce(new ApiError('权限已变更',403,'forbidden')).mockResolvedValueOnce({id:'recovered',status:'invalid_file',matches:[]});
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'pending.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect([...document.body.querySelectorAll('button')].find(button=>button.textContent==='取消')!.disabled).toBe(true);
  const pending=[...document.body.querySelectorAll('button')].find(button=>button.textContent==='正在核验并保存…')!;
  expect(pending.disabled).toBe(true);expect(pending.closest('[data-slot="dialog-footer"]')).not.toBeNull();
  await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  expect(document.body.querySelector('[role=dialog]')).not.toBeNull();expect(document.body.querySelector('[role=alertdialog]')).toBeNull();
  await act(async()=>rejectRequest(new ApiError('服务暂不可用',503,'service_unavailable',{},true)));
  await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  expect(document.body.querySelector('[role=dialog]')).not.toBeNull();expect(document.body.textContent).toContain('结果尚未确认');
  await act(async()=>{click('重试本次核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(document.body.textContent).toContain('结果尚未确认');expect(input.disabled).toBe(true);
  expect(state.request.mock.calls[0][4]).toBe(state.request.mock.calls[1][4]);
  await act(async()=>{click('重试本次核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(state.request.mock.calls[0][4]).toBe(state.request.mock.calls[2][4]);
  await act(async()=>click('完成'));
  expect(document.body.querySelector('[role=dialog]')).toBeNull();
});

test('TXT历史内容匹配明确显示未含生成标识',async()=>{
 state.request.mockResolvedValue({status:'missing_metadata',historical_content_match:true,metadata:null,matches:[],content_matches:true,artifact_hash_matches:false});
 await act(async()=>root.render(<ContentProvenancePage inspect/>));await act(async()=>click('发起文件核验'));
 const input=document.body.querySelector('input[type=file]') as HTMLInputElement;expect(input.accept).toContain('.txt');
 Object.defineProperty(input,'files',{value:[new File(['原文'],'历史.txt',{type:'text/plain'})]});
 await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
 expect(state.request).toHaveBeenCalledWith('test-token','product/content-provenance/inspect','POST',expect.objectContaining({mime_type:'text/plain',file_name:'历史.txt'}),expect.any(String));
 expect(document.body.textContent).toContain('历史内容匹配，未含生成标识');expect(document.body.textContent).toContain('未验证数字签名');expect(document.body.textContent).not.toContain('验证成功');
});

for (const inspect of [false, true]) {
  test(`${inspect ? '核验记录' : '生成内容台账'}网络失败统一notification且重新渲染不重复`, async () => {
    state.readError = '服务响应未确认，请使用原请求重试。';
    await act(async () => root.render(<ContentProvenancePage inspect={inspect}/>));
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(host.textContent).not.toContain(state.readError);
    expect(toast.error).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining(state.readError), expect.objectContaining({action:expect.objectContaining({label:'重试'})}));
    await act(async () => root.render(<ContentProvenancePage inspect={inspect}/>));
    expect(toast.error).toHaveBeenCalledOnce();
    expect(state.reads.some(path => path.endsWith('/settings'))).toBe(false);
    expect(state.reads.some(path => path.includes(inspect ? '/verifications?' : '/records?'))).toBe(true);
  });
}

for (const inspect of [false, true]) {
  test(`${inspect ? '核验记录' : '生成内容台账'}首次加载延迟显示骨架且完成后显示真实空态`, async () => {
    vi.useFakeTimers();
    try {
      state.readLoading = true;
      await act(async () => root.render(<ContentProvenancePage inspect={inspect}/>));
      expect(host.querySelector('[data-slot="skeleton"]')).toBeNull();
      expect(host.textContent).not.toContain(inspect ? '暂无核验记录' : '暂无生成内容记录');
      await act(async () => vi.advanceTimersByTime(250));
      expect(host.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(5);
      expect(host.querySelector('[role="status"][aria-busy="true"]')?.textContent).toBe('加载中');
      expect(host.textContent).not.toContain('正在加载台账');
      expect(host.textContent).not.toContain('正在读取核验记录');
      state.readLoading = false;
      await act(async () => root.render(<ContentProvenancePage inspect={inspect}/>));
      expect(host.querySelector('[data-slot="skeleton"]')).toBeNull();
      expect(host.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
      expect(host.textContent).toContain(inspect ? '暂无核验记录' : '暂无生成内容记录');
    } finally {
      vi.useRealTimers();
    }
  });
}

for(const closeVia of ['取消','关闭','Escape','遮罩']) {
 test(`只读生成内容详情通过${closeVia}直接关闭，焦点返回查看按钮且重新打开不残留折叠状态`,async()=>{
  const row={id:'history-test',content:'历史原文',configuration_status:'historical_unmarked',content_type:'text',metadata:null};
  state.records=[row];state.detail=row;
  await act(async()=>root.render(<ContentProvenancePage/>));
  const opener=[...host.querySelectorAll('button')].find(button=>button.textContent==='查看详情')!;
  opener.focus();await act(async()=>opener.click());
  await vi.waitFor(()=>expect(document.activeElement?.textContent).toBe('内容详情'));
  const details=document.querySelector('details')!;
  details.open=true;
  if(closeVia==='Escape')await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  else if(closeVia==='遮罩'){
   // Radix attaches its outside-pointer listener after the opening event.
   await act(async()=>new Promise(resolve=>setTimeout(resolve,1)));
   const overlay=document.querySelector('[data-slot="dialog-overlay"]')!;
   const event=new Event('pointerdown',{bubbles:true});Object.defineProperty(event,'pointerType',{value:'mouse'});
   await act(async()=>overlay.dispatchEvent(event));
  }else await act(async()=>click(closeVia));
  await vi.waitFor(()=>expect(document.querySelector('[role=dialog]')).toBeNull());
  expect(document.querySelector('[role=alertdialog]')).toBeNull();
  await vi.waitFor(()=>expect(document.activeElement===opener).toBe(true));
  await act(async()=>opener.click());
  expect(document.querySelector('details')?.open).toBe(false);
 });
}

test('补录七键不会使历史记录获得原始溯源包下载能力',async()=>{
 const row={id:'history-supplemented',content:'历史原文',configuration_status:'historical_unmarked',metadata:null,supplemental_status:'recorded',supplemental_metadata:{Label:'1',ContentProducer:'真实主体',ProduceID:'supplement-one',ReservedCode1:'hash',ContentPropagator:'真实主体',PropagateID:'',ReservedCode2:''}};
 state.records=[row];state.detail=row;
 await act(async()=>root.render(<ContentProvenancePage/>));
 await act(async()=>click('查看详情'));
 const artifact=[...document.querySelectorAll('button')].find(button=>button.textContent==='下载溯源文件包')!;
 expect(artifact.disabled).toBe(true);expect(artifact.title).toContain('正式登记编号不生成原始溯源文件包');
 expect(document.body.textContent).not.toContain('历史补录 · 原始文件未含标识');expect(state.request).not.toHaveBeenCalled();
});

test('核验记录文件类型tag优先声明MIME，后缀兼容大小写，未知不误标TXT且详情使用同一格式',async()=>{
 state.history=[
  {id:'mime-first',file_name:'mismatch.png',mime_type:'application/json'},
  {id:'png',file_name:'upload',mime_type:'image/png'},
  {id:'txt',file_name:'original',mime_type:'text/plain; charset=utf-8'},
  {id:'fallback',file_name:'OLD.TXT',mime_type:'application/octet-stream'},
  {id:'extension',file_name:'OLD.JSON'},
  {id:'no-extension',file_name:'original'},
  {id:'unsupported-mime',file_name:'looks-like.txt',mime_type:'application/pdf'},
 ];
 state.detail=state.history[0];
 await act(async()=>root.render(<ContentProvenancePage inspect/>));
 const headers=[...host.querySelectorAll('thead th')].map(node=>node.textContent);
 expect(headers.indexOf('文件类型')).toBe(headers.indexOf('文件名')+1);
 const tags=[...host.querySelectorAll('tbody tr')].map(row=>row.querySelectorAll('td')[2].querySelector('[data-slot="badge"]')!);
 expect(tags.map(tag=>tag.textContent)).toEqual(['JSON','PNG','TXT','TXT','JSON','未知','未知']);
 expect(tags[0].getAttribute('title')).toContain('声明的 MIME');expect(tags[3].getAttribute('title')).toContain('按文件名后缀');
 await act(async()=>click('查看结果'));
 const dialog=document.querySelector('[role=dialog]')!;
 expect([...dialog.querySelectorAll('dt')].find(node=>node.textContent==='文件类型')?.nextElementSibling?.textContent).toBe('JSON');
 expect(dialog.textContent).toContain('application/json');
});


test('台账补齐五列，真实预览可打开详情，未关联和未留存不冒充成功',async()=>{
 state.records=[{id:'record-columns',job_id:'job-columns',account_id:'user-columns',content_type:'text',content:'真实首行\n实际完整输出',content_name:'真实首行',content_name_source:'content_first_line',input_summary:'实际用户输入摘要',attachment_id:null,filing_status:'not_recorded',configuration_status:'configured'}];
 state.detail=state.records[0];
 await act(async()=>root.render(<ContentProvenancePage/>));
 for(const label of ['预览','附件ID','任务ID','输入摘要','备案状态'])expect([...host.querySelectorAll('th')].some(node=>node.textContent?.includes(label))).toBe(true);
 expect(host.textContent).toContain('job-columns');expect(host.textContent).toContain('实际用户输入摘要');expect(host.textContent).toContain('未关联');expect(host.textContent).not.toContain('已备案');
 expect(host.querySelector('[title^="由留存内容首个可读行"]')?.getAttribute('title')).toContain('非原始名称');
 await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="预览 record-columns"]')!.click());
 expect(document.querySelector('[aria-label="留存内容预览"]')?.textContent).toBe(state.records[0].content);
});

for (const inspect of [false, true]) {
  test(`${inspect ? '核验记录' : '生成内容台账'}首次失败使用通知重试，不显示空表格或分页`, async () => {
    state.readMissing = true;
    state.readError = '服务暂不可用（HTTP 502），请稍后重试。';
    await act(async () => root.render(<ContentProvenancePage inspect={inspect}/>));
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(host.textContent).not.toContain(state.readError);
    expect(toast.error).toHaveBeenCalledOnce();
    expect(host.querySelector('table')).toBeNull();
    expect(host.textContent).not.toContain('暂无');
    expect(host.textContent).not.toContain('每页');
    await act(async () => { (vi.mocked(toast.error).mock.calls[0][1]!.action as Action).onClick({} as never); });
    expect(state.refresh).toHaveBeenCalledOnce();
  });
  test(`${inspect ? '核验记录' : '生成内容台账'}刷新失败保留记录并标明不是最新结果`, async () => {
    state.history = [{id:'saved-one',file_name:'保留的核验.json',status:'matched'}];
    state.records = [{id:'saved-one',content:'保留的生成内容',account_id:'test-user'}];
    state.readError = '服务暂不可用（HTTP 502），请稍后重试。';
    await act(async () => root.render(<ContentProvenancePage inspect={inspect}/>));
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(host.querySelector('table')).not.toBeNull();
    expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining('刷新失败'), expect.objectContaining({description:'已保留上次成功读取的内容，可能不是最新结果。'}));
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(host.textContent).not.toContain('暂无');
  });
}


async function addCondition(text:string){
 const trigger=[...host.querySelectorAll('button')].find(button=>button.textContent==='添加条件')!;
 await act(async()=>trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true})));
 const item=[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node=>node.textContent===text)!;
 await act(async()=>item.click());
}
test('筛选与对应列同名，组合提交到服务端并重置分页与全部字段',async()=>{
 state.records=Array.from({length:30},(_,index)=>({id:`filter-${index}`}));
 await act(async()=>root.render(<ContentProvenancePage/>));
 expect([...host.querySelectorAll('label')].some(node=>node.querySelector('span')?.textContent==='ProduceID')).toBe(false);
 for(const text of ['ProduceID','内容名称','附件ID','附件ID查询','任务ID','输入摘要','备案状态'])await addCondition(text);
 expect([...host.querySelectorAll('button')].some(button=>button.textContent==='添加条件')).toBe(false);
 const labels=['内容ID','ProduceID','内容类型','内容名称','附件ID','任务ID','输入摘要','用户ID','备案状态'];
 for(const text of labels){expect([...host.querySelectorAll('label')].some(node=>node.querySelector('span')?.textContent===text)).toBe(true);expect([...host.querySelectorAll('th')].some(node=>node.textContent===text)).toBe(true);}
 const field=(text:string)=>[...host.querySelectorAll('label')].find(node=>node.querySelector('span')?.textContent===text)!;
 const fill=async(text:string,v:string)=>{const input=field(text).querySelector('input')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,v);input.dispatchEvent(new Event('input',{bubbles:true}));});};
 const select=async(text:string,v:string)=>{const control=field(text).querySelector('select')!;await act(async()=>{control.value=v;control.dispatchEvent(new Event('change',{bubbles:true}));});};
 await act(async()=>click('下一页'));
 const latest=()=>new URL(state.reads.filter(path=>path.includes('/records?')).at(-1)!,'http://localhost').searchParams;
 expect(latest().get('page')).toBe('2');
 await fill('内容ID',' content-one ');await fill('ProduceID','aigc-one');await fill('内容名称','真实名称');await fill('任务ID','job-one');await fill('输入摘要','实际输入');await fill('用户ID','user-one');
 await select('内容类型','text');await select('附件ID','unlinked');await select('备案状态','not_recorded');
 const preset=host.querySelector<HTMLSelectElement>('select[aria-label="记录时间快捷范围"]')!;await act(async()=>{preset.value='last7';preset.dispatchEvent(new Event('change',{bubbles:true}));});
 const week=presetRange('last7');
 await act(async()=>click('查询'));
 const query=latest();expect(query.get('page')).toBe('1');
 expect(Object.fromEntries(query)).toMatchObject({content_id:'content-one',produce_id:'aigc-one',content_name:'真实名称',task_id:'job-one',input_summary:'实际输入',user_query:'user-one',content_type:'text',attachment_status:'unlinked',filing_status:'not_recorded',start_date:week.from,end_date:week.to});
 await act(async()=>click('重置'));
 expect(latest().get('page')).toBe('1');for(const [key,v] of latest())if(!['page','page_size'].includes(key))expect(v).toBe('');
 for(const input of host.querySelectorAll('input:not([type=hidden])'))if(input.closest('form'))expect((input as HTMLInputElement).value).toBe('');
});


test('编号以无前缀值展示但详情请求仍使用完整内容ID',async()=>{
 state.records=[{id:'aigc_abc123',produce_id:'aigc_abc123',job_id:'task_taskbody',account_id:'acc_userbody',content_type:'text',content:'完整内容'}];state.detail=state.records[0];
 await act(async()=>root.render(<ContentProvenancePage/>));
 const row=host.querySelector('tbody tr')!;expect(row.textContent).toContain('taskbody');expect(row.textContent).toContain('userbody');expect(row.textContent).not.toContain('aigc_');expect(row.textContent).not.toContain('task_');expect(row.querySelector('[title="aigc_abc123"]')?.textContent).toBe('abc123');
 await act(async()=>click('查看详情'));expect(state.reads).toContain('product/content-provenance/records/aigc_abc123');
});


test('真实文本缩略图包含原文行，可查看并下载已持久化TXT附件',async()=>{
 const row={id:'history-thumb',produce_id:'formal-id',attachment_id:'attachment-id',registered_at:'2026-12-03T01:00:00Z',content_type:'text',content:'真实第一行\n真实第二行',configuration_status:'historical_unmarked'};
 state.records=[row];state.detail=row;
 state.request.mockResolvedValue({file_name:'formal-id.txt',mime_type:'text/plain; charset=utf-8',content_base64:btoa('stored bytes')});
 const create=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:test');const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});const anchor=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
 try{
  await act(async()=>root.render(<ContentProvenancePage/>));
  const thumbnail=host.querySelector('svg[aria-label="TXT 文档缩略图"]')!;expect(thumbnail).not.toBeNull();expect(thumbnail.textContent).toContain('真实第一行');expect(thumbnail.textContent).toContain('真实第二行');
  await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="预览 history-thumb"]')!.click());
  await act(async()=>click('下载 TXT 附件'));expect(state.request).toHaveBeenCalledWith('test-token','product/content-provenance/records/history-thumb/attachment');
 }finally{create.mockRestore();revoke.mockRestore();anchor.mockRestore();}
});

for(const closeVia of ['关闭','Escape','遮罩']) {
 test(`完成的核验结果通过${closeVia}直接关闭且不提示未保存`,async()=>{
  state.request.mockResolvedValue({id:'completed-close',status:'missing_metadata',matches:[]});
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'completed.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(document.querySelector('[aria-label=核验结果]')).not.toBeNull();
  if(closeVia==='Escape')await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  else if(closeVia==='遮罩'){
   await act(async()=>new Promise(resolve=>setTimeout(resolve,1)));
   const overlay=document.querySelector('[data-slot="dialog-overlay"]')!;
   const event=new Event('pointerdown',{bubbles:true});Object.defineProperty(event,'pointerType',{value:'mouse'});
   await act(async()=>overlay.dispatchEvent(event));
  }else await act(async()=>click(closeVia));
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(document.querySelector('[role=alertdialog]')).toBeNull();
 });
}

test('图片素材使用真实缩略图和关联内容摘要，未配置读取不影响文本列表',async()=>{
 const image={id:'asset_00000000-0000-0000-0000-000000000001',attachment_id:'asset_00000000-0000-0000-0000-000000000001',content_type:'image',content:'本人作品\n本人描述',content_name:'本人作品',preview_url:'https://fixture.test/authorized.webp',configuration_status:'existing_image_asset',source:'已有图片素材 · 关联作品',explicit_label_status:'not_applicable',implicit_label_status:'not_applicable'};
 state.records=[image,{id:'text-row',content_type:'text',content:'文本记录'}];state.detail=image;
 await act(async()=>root.render(<ContentProvenancePage/>));
 expect(host.querySelector('img[alt="图片素材缩略图"]')?.getAttribute('src')).toBe(image.preview_url);expect([...host.querySelectorAll('th')].some(node=>node.textContent==='内容摘要')).toBe(true);expect(host.textContent).toContain('本人描述');
 await act(async()=>host.querySelector<HTMLButtonElement>(`[aria-label="预览 ${image.id}"]`)!.click());
 expect(document.querySelector('img[alt="图片素材大图"]')?.getAttribute('src')).toBe(image.preview_url);expect(document.querySelector('[role=dialog]')?.textContent).toContain('未发现对应 AI 图片生成记录');expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('下载 TXT 附件');
 await act(async()=>click('关闭'));
 state.records=[{...image,preview_url:undefined,preview_error:'尚未配置图片存储读取授权。',preview_status:'unavailable'},{id:'text-row',content_type:'text',content:'文本记录'}];
 await act(async()=>root.render(<ContentProvenancePage/>));expect(host.textContent).toContain('图片读取未配置');expect(host.textContent).toContain('文本记录');
});


test('已持久化JSON成品默认下载保留服务端文件名和字节，原文明确标示不含标识',async()=>{
 const row={id:'generated-file',content_type:'text',content:'真实输出',configuration_status:'configured',attachment_id:'attachment',attachment_mime_type:'application/json'};state.records=[row];state.detail=row;
 const content=JSON.stringify({format:'xyuno-provenance/v1',content:'真实输出',AIGC:{Label:'1'}}),fileName='generated-file.aigc.json';
 state.request.mockResolvedValue({file_name:fileName,mime_type:'application/json',content_base64:btoa(unescape(encodeURIComponent(content)))});
 const create=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:test'),revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
 let downloaded='';const anchor=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){downloaded=this.download;});
 try{
  await act(async()=>root.render(<ContentProvenancePage/>));await act(async()=>click('查看详情'));
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('导出原文（不含标识）');expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('下载 TXT 附件');
  await act(async()=>click('下载带标识成品'));
  expect(state.request).toHaveBeenCalledWith('test-token','product/content-provenance/records/generated-file/attachment');expect(downloaded).toBe(fileName);expect((create.mock.calls[0][0] as Blob).type).toBe('application/json');
 }finally{create.mockRestore();revoke.mockRestore();anchor.mockRestore();}
});


test('图片ProduceID明确是素材登记身份，无关联名称与任务字段不冒充生成数据',async()=>{
 const image={id:'asset_registered',produce_id:'e4a1b340-4894-4cd6-a20b-4feb66e366e2',produce_id_kind:'asset_registration',registered_at:'2026-12-03T03:00:00Z',attachment_id:'asset_registered',content_type:'image',content:'',content_name:null,metadata:null,configuration_status:'existing_image_asset',explicit_label_status:'not_applicable',implicit_label_status:'not_applicable'};
 state.records=[image];state.detail=image;await act(async()=>root.render(<ContentProvenancePage/>));
 const row=host.querySelector('tbody tr')!;expect(row.textContent).toContain(image.produce_id);expect(row.querySelector('[title^="素材登记编号"]')).not.toBeNull();expect(row.textContent).toContain('未关联名称');expect(row.textContent).toContain('暂无关联文字');expect(row.textContent).toContain('不适用');
 await act(async()=>click('查看详情'));const dialog=document.querySelector('[role=dialog]')!;
 expect(dialog.textContent).toContain('ProduceID（素材登记编号）');expect(dialog.textContent).toContain('素材登记时间');expect(dialog.textContent).toContain('不代表 AI 生成');expect(dialog.textContent).not.toContain('1（AI 生成内容）');
});

for (const status of ['matched','missing_metadata','unmatched','invalid_file']) {
 test(`核验${status}固定保留参考信息字段并区分字段来源`,async()=>{
  const metadata=status==='matched'||status==='unmatched'?{Label:'1',ContentProducer:'producer-from-file',ProduceID:'produce-original',ReservedCode1:'a'.repeat(64)}:null;
  state.history=[{id:'verify-reference',file_name:'reference.png',status}];
  state.detail={...state.history[0],mime_type:'image/png',metadata,actor_id:'verifier-not-user',content_hash:status==='invalid_file'?null:'content-sha256',content_sha1:status==='invalid_file'?null:'content-sha1',file_sha1:'uploaded-file-sha1',matches:status==='matched'?[{id:'source-one',content_type:'image',content_name:'原内容名称',account_id:'original-user',model:'original-model',input_summary:'用户关键词',explicit_label_status:'unknown',implicit_label_status:'embedded'}]:[]};
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('查看结果'));
  const section=document.querySelector('[aria-label="核验信息字段"]')!;
  const fields=Object.fromEntries([...section.querySelectorAll('dl>div')].map(row=>[row.querySelector('dt')!.textContent,row.querySelector('dd')!.textContent]));
  expect(Object.keys(fields)).toEqual(['内容属性（Label）','生成主体','算法名称','模型标识','生成 ID（ProduceID）','内容摘要（ReservedCode1）','传播主体（ContentPropagator）','传播编号（PropagateID）','传播扩展（ReservedCode2）','哈希校验值','内容名称','用户 ID','内容类型','用户生成关键词','文件格式','显式标识','隐式标识','SHA1','上传文件 SHA1']);
  expect(fields['上传文件 SHA1']).toBe('uploaded-file-sha1');
  expect(fields['生成 ID（ProduceID）']).not.toContain('verify-reference');
  expect(fields['用户 ID']).not.toContain('verifier-not-user');
  expect(fields.SHA1).not.toContain('content-sha256');
  if(status==='matched'){
   expect(fields['用户 ID']).toBe('original-user');expect(fields['模型标识']).toBe('original-model');expect(fields['生成 ID（ProduceID）']).toBe('produce-original');expect(fields['显式标识']).toBe('未验证');expect(fields['内容类型']).toBe('图片（image）');
  }else{
   expect(fields['模型标识']).toContain('未关联');
   if(status==='unmatched')expect(fields['生成 ID（ProduceID）']).toBe('produce-original');
   else expect(fields['生成 ID（ProduceID）']).toContain(status==='invalid_file'?'解析失败':'未携带');
  }
 });
}

test('已关联但字段未留存及旧核验没有SHA1时逐项说明原因',async()=>{
 state.history=[{id:'saved-reference',status:'matched'}];
 state.detail={...state.history[0],metadata:{Label:'1',ProduceID:'actual-produce-id'},matches:[{id:'matched-source'}]};
 await act(async()=>root.render(<ContentProvenancePage inspect/>));await act(async()=>click('查看结果'));
 const section=document.querySelector('[aria-label="核验信息字段"]')!;
 const field=(name:string)=>[...section.querySelectorAll('dl>div')].find(row=>row.querySelector('dt')?.textContent===name)?.querySelector('dd')?.textContent;
 expect(field('生成主体')).toContain('元数据未提供该字段或值为空');
 expect(field('用户 ID')).toBe('关联记录未留存该信息');
 expect(field('用户生成关键词')).toBe('关联记录未留存该信息');
 expect(field('SHA1')).toContain('无法从 SHA-256 还原');
 expect(field('上传文件 SHA1')).toContain('历史文件字节不可用');
});

test('可选ProduceID随JPG文件提交',async()=>{
 state.request.mockResolvedValue({status:'missing_metadata',metadata:null,matches:[]});
 await act(async()=>root.render(<ContentProvenancePage inspect/>));await act(async()=>click('发起文件核验'));
 const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
 expect(input.accept).toContain('.mp3');expect(input.accept).toContain('.jpg');
 const idInput=document.querySelector('#provenance-produce-id') as HTMLInputElement;
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;
 await act(async()=>{setter.call(idInput,'requested-id');idInput.dispatchEvent(new Event('input',{bubbles:true}));});
 Object.defineProperty(input,'files',{value:[new File(['jpeg-bytes'],'probe.JPG')]});
 await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
 await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
 expect(state.request).toHaveBeenCalledWith('test-token','product/content-provenance/inspect','POST',expect.objectContaining({mime_type:'image/jpeg',produce_id:'requested-id'}),expect.any(String));
});


test('图片生成示例在列表展示具体任务和提示词，与详情使用同一业务链',async()=>{
 const image={id:'asset_image_example',content_type:'image',configuration_status:'local_image_example',content:'图片说明',job_id:'task_904a83e9-6851-43dd-81ee-3908aa9f2c76',input_summary:'为互动故事绘制国风封面',model:'qwen-image-2.0-pro',producer_name:'南京芯伴智能科技有限公司',step_name:'image_render',request_id:'req_image_example',conversation_id:'conv_image_example',metadata:{Label:'1'}};
 state.records=[image];state.detail=image;await act(async()=>root.render(<ContentProvenancePage/>));
 const row=host.querySelector('tbody tr')!;expect(row.textContent).toContain('904a83e9-6851-43dd-81ee-3908aa9f2c76');expect(row.textContent).toContain(image.input_summary);expect(row.textContent).not.toContain('不适用');
 await act(async()=>click('查看详情'));const detail=document.querySelector('[role=dialog]')!;expect(detail.textContent).toContain(image.request_id);expect(detail.textContent).toContain(image.model);expect(detail.textContent).not.toContain('未发现对应 AI 图片生成记录');
});
