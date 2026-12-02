// @vitest-environment jsdom
import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {ContentProvenancePage} from '@/live/domains/content-provenance/page';
const state=vi.hoisted(()=>({demo:false,readLoading:false,readError:'',request:vi.fn(),reads:[] as string[],history:[] as Record<string,unknown>[],detail:null as Record<string,unknown>|null}));
vi.mock('@/live/auth/session',()=>({useAdmin:()=>({token:'test-token',target:{version:'v1'}})}));
vi.mock('@/live/security-audit-data',()=>({useAuditDemo:()=>state.demo,setAuditDemo:vi.fn()}));
vi.mock('@/live/infra/resource',()=>({useResourceRead:(path:string)=>{state.reads.push(path);return {data:state.readLoading?undefined:path.endsWith('/settings')?{configured:false,producer_name:'南京芯伴智能科技有限公司'}:path.includes('/verifications/')?state.detail:path.includes('/verifications?')?{items:state.history,total:state.history.length}:undefined,loading:state.readLoading,error:state.readError||undefined,refresh:vi.fn()};}}));
vi.mock('@/live/infra/api',async()=>({...await vi.importActual('@/live/infra/api'),adminRequest:state.request}));
let host:HTMLDivElement,root:Root;
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});host=document.createElement('div');document.body.append(host);root=createRoot(host);state.demo=false;state.readLoading=false;state.readError='';state.request.mockReset();state.reads=[];state.history=[];state.detail=null;});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
const click=(text:string)=>{const button=Array.from(document.body.querySelectorAll('button')).find(b=>b.textContent===text)!;button.click();};
test('真实核验发送实际文件字节并保留缺标识结果',async()=>{
  state.request.mockResolvedValue({status:'missing_metadata',metadata:null,matches:[],artifact_hash:'hash',verification:'文件自述标识不等于可信来源。'});
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['hello'],'probe.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(state.request).toHaveBeenCalledWith('test-token','product/content-provenance/inspect','POST',expect.objectContaining({file_name:'probe.json',mime_type:'application/json',content_base64:'aGVsbG8=',request_id:expect.any(String)}),expect.any(String));
  expect(document.body.textContent).toContain('缺少溯源标识');expect(document.body.textContent).not.toContain('验证成功');
  await act(async()=>click('清除文件'));
  expect(document.body.textContent).toContain('未选择文件');expect(document.body.textContent).not.toContain('本次核验结果');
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
test('同文件再次核验创建新请求，清除上传不清除已完成结论',async()=>{
  state.request.mockResolvedValue({id:'verification-one',status:'missing_metadata',metadata:null,matches:[],created_at:'2026-12-02T04:00:00Z'});
  await act(async()=>root.render(<ContentProvenancePage inspect/>));
  await act(async()=>click('发起文件核验'));
  const input=document.body.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{value:[new File(['{}'],'repeat.json',{type:'application/json'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await act(async()=>{click('开始核验');await new Promise(resolve=>setTimeout(resolve,100));});
  await act(async()=>{click('再次核验此文件');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(state.request.mock.calls).toHaveLength(2);
  expect(state.request.mock.calls[0][3].request_id).not.toBe(state.request.mock.calls[1][3].request_id);
  await act(async()=>click('继续核验其他文件'));
  expect(document.body.textContent).not.toContain('本次核验结果');expect(document.body.textContent).toContain('核验记录');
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
  await act(async()=>{click('重试本次核验');await new Promise(resolve=>setTimeout(resolve,100));});
  expect(state.request.mock.calls[0][3].request_id).toBe(state.request.mock.calls[1][3].request_id);
  expect(state.request.mock.calls[0][4]).toBe(state.request.mock.calls[1][4]);
  expect(document.body.textContent).toContain('本次核验结果');expect(document.body.textContent).not.toContain('结果尚未确认');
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
  const actorCells=()=>[...host.querySelectorAll('tbody tr')].map(row=>row.querySelectorAll('td')[3]?.textContent);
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
 for(const legacy of ['q','produce_id','user_id'])expect(params.has(legacy)).toBe(false);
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
  test(`${inspect ? '核验记录' : '生成内容台账'}网络失败只在列表展示一次错误`, async () => {
    state.readError = '服务响应未确认，请使用原请求重试。';
    await act(async () => root.render(<ContentProvenancePage inspect={inspect}/>));
    const alerts = [...host.querySelectorAll('[role="alert"]')];
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toContain(state.readError);
    expect(alerts[0].closest('section[aria-label]')).not.toBeNull();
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
      expect(host.querySelector('[aria-busy="true"]')?.textContent).toBe('加载中');
      expect(host.textContent).not.toContain('正在加载台账');
      expect(host.textContent).not.toContain('正在读取核验记录');
      state.readLoading = false;
      await act(async () => root.render(<ContentProvenancePage inspect={inspect}/>));
      expect(host.querySelector('[data-slot="skeleton"]')).toBeNull();
      expect(host.textContent).toContain(inspect ? '暂无核验记录' : '暂无生成内容记录');
    } finally {
      vi.useRealTimers();
    }
  });
}
