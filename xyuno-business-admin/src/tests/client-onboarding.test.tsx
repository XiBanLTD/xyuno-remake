// @vitest-environment jsdom
import { chooseSelect } from './ui-controls';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminClient } from '@xinyuzhou/admin-ui/communication/client';
import { ClientEditor, ClientCertificate, Manager, clientStepCompletion, OnboardingSteps, type ManagedClient } from '@xinyuzhou/admin-ui/communication';
const toastErrors=vi.hoisted(()=>vi.fn());
vi.mock('sonner',async importOriginal=>{const actual=await importOriginal<typeof import('sonner')>();return {...actual,toast:{...actual.toast,error:toastErrors}};});
let react: Root, host: HTMLDivElement;
beforeEach(() => { toastErrors.mockClear(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true); sessionStorage.clear(); const stored=new Map<string,string>(); vi.stubGlobal('localStorage',{getItem:(key:string)=>stored.get(key)??null,setItem:(key:string,value:string)=>stored.set(key,value),removeItem:(key:string)=>stored.delete(key)}); host=document.createElement('div'); document.body.append(host); react=createRoot(host); });
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await act(async () => react.unmount()); host.remove(); vi.unstubAllGlobals(); });
async function fill(label: string,value: string) {
  const element=[...document.querySelectorAll('label')].find(field => field.firstElementChild?.textContent===label)!.querySelector('input,textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,'value')!.set!.call(element,value); element.dispatchEvent(new Event('input',{bubbles:true})); });
}
async function click(text:string) { await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent===text)!.click()); }
it('saves real Client service parameters and guards unsaved edits',async () => {
  const onSave=vi.fn(); await act(async () => react.render(<ClientEditor busy={false} onClose={vi.fn()} onSave={onSave}/>));
  expect(document.querySelectorAll('[role="dialog"] input,[role="dialog"] textarea')).toHaveLength(6);
  expect(document.querySelector('[role="dialog"] nav[aria-label="Client 接入步骤"]')?.textContent).toContain('证书准备');
  expect([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] nav button')].slice(1).every(button=>button.disabled)).toBe(true);
  await fill('IP 地址','192.168.10.25'); await fill('说明','测试 Client'); await click('取消');
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('有未保存的修改'); await click('继续编辑'); await click('保存并下一步');
  expect(onSave).toHaveBeenCalledWith({address:'192.168.10.25',description:'测试 Client',port:18443,servername:'xyuno-client',connect_timeout_ms:3000,request_timeout_ms:10000});
});
it('uses a real Chinese file picker and rejects private key files before any request',async () => {
  const onUpload=vi.fn(); await act(async () => react.render(<ClientCertificate address="192.168.10.25" capabilities={{diagnostics:true,certificate_issuing:false,certificate_import:true}} busy={false} onClose={vi.fn()} onUpload={onUpload}/>));
  expect(document.querySelector('[role="dialog"] input[type="file"]')).toBeNull();
  const mode=[...document.querySelectorAll('[role="dialog"] label')].find(field=>field.firstElementChild?.textContent==='证书准备方式')!.querySelector('button')!;
  await chooseSelect(mode,'upload');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('选择文件');
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Choose File');
  const file=new File(['-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----'],'private.pem',{type:'text/plain'});
  Object.defineProperty(file,'text',{value:async()=> '-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----'});
  const picker=document.querySelector<HTMLInputElement>('input[type=file]')!;
  await act(async () => { Object.defineProperty(picker,'files',{value:[file]}); picker.dispatchEvent(new Event('change',{bubbles:true})); });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('private.pem'); await click('上传证书');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('不接受私钥'); expect(onUpload).not.toHaveBeenCalled();
});

const managed: ManagedClient = {id:'client-id',node_id:'generated-client',address:'192.168.10.25',description:'服务节点',port:18443,servername:'xyuno-client',candidate_port:18444,connect_timeout_ms:3000,request_timeout_ms:10000,control_version:1,updated_at:'2026-11-24T00:00:00Z',status:'draft',authentication:{status:'pending',message:'请先登记证书。'},diagnostics:[],certificates:[],links:[],runs:[]};
it('opens the saved service workspace and renders real diagnostic layer failures',async()=>{
  let saved:ManagedClient|undefined;
  const fetcher=vi.fn(async(url:string,options?:RequestInit)=>{
    if(url.endsWith('/capabilities'))return Response.json({diagnostics:true,certificate_issuing:true,certificate_import:true});
    if(options?.method==='POST'){
      if(url.endsWith('/diagnostics'))saved={...saved!,status:'diagnosed',diagnostics:[{id:'diagnostic-id',created_at:'2026-11-24T00:00:01Z',layers:{icmp:{status:'unavailable',code:'ICMP_UNAVAILABLE',message:'当前主机未提供 Ping 工具'},tcp:{status:'failed',code:'CONNECTION_REFUSED',message:'目标端口拒绝连接'},tls:{status:'skipped',code:'SKIPPED',message:'TCP 未连接'},application:{status:'skipped',code:'SKIPPED',message:'TLS 未连接'}}}]};
      else saved={...managed,...JSON.parse(String(options.body))};
      return Response.json(saved);
    }
    return Response.json(url.includes('/clients?')?{items:saved?[saved]:[],total:saved?1:0,page:1,page_size:20}:saved);
  });
  vi.stubGlobal('fetch',fetcher);
  await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));
  expect(document.querySelector('table[aria-label="Client 节点"]')).not.toBeNull(); await click('添加服务'); await click('下一步');
  await fill('IP 地址','192.168.10.25'); await fill('服务端口','19443'); await fill('连接超时（秒）','2.5'); await fill('响应空闲超时（秒）','15'); await click('保存并下一步');
  const create=fetcher.mock.calls.find(([url,options])=>url==='/api/service-connections/clients'&&options?.method==='POST')!;
  expect(JSON.parse(String(create[1]!.body))).toMatchObject({address:'192.168.10.25',port:19443,connect_timeout_ms:2500,request_timeout_ms:15000});
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('证书 · 192.168.10.25');
  expect(document.querySelector('[role="dialog"] input[type="file"]')).toBeNull();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('后台生成');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('生成并下载部署包');
  await click('取消');await click('上一步');
  expect(document.querySelector('[aria-label="Client 服务配置"]')?.textContent).toContain('19443');
  expect(document.querySelector('[aria-label="Client 服务配置"]')?.textContent).toContain('15 秒');
  await click('检测连通性');
  // Results are revealed one step at a time after the answer arrives.
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,1300));});
  expect(document.querySelector('[aria-label="连通检测结果"]')?.textContent).toContain('当前主机未提供 Ping 工具');
  expect(document.querySelector('[aria-label="连通检测结果"]')?.textContent).toContain('目标端口拒绝连接');
  await click('下一步');
  expect(document.querySelector('[aria-label="Client 证书"]')).not.toBeNull();
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='下一步')?.disabled).toBe(true);
  expect(document.querySelector('[aria-label="Client 服务配置"] nav button')).toBeNull();

});
it('retains form input when the service records a rejected request instead of claiming configuration success',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>Response.json(options?.method==='POST'?{id:'rejected',status:'failed',error:'目标 IP 不允许'}:url.endsWith('/capabilities')?{diagnostics:true,certificate_issuing:false,certificate_import:true}:{items:[],total:0,page:1,page_size:20})));
  await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>)); await click('添加服务'); await click('下一步'); await fill('IP 地址','192.168.10.25'); await click('保存并下一步');
  expect(toastErrors).toHaveBeenCalledWith('保存服务配置失败',expect.objectContaining({description:'目标 IP 不允许'}));
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('目标 IP 不允许');
  expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('192.168.10.25');
  expect(document.querySelector('[aria-label="Client 服务配置"]')).toBeNull();
});

it('notifies a failed list once and never presents it as an empty Client collection',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.endsWith('/capabilities')?Response.json({diagnostics:true,certificate_import:true,certificate_issuing:false}):Response.json({error:{message:'找不到指定记录。'}},{status:404})));
  await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));
  expect(host.textContent).toContain('Client 列表暂时无法加载');expect(host.textContent).not.toContain('尚未添加 Client');
  expect(host.querySelector('[role="alert"]')).toBeNull();await click('重试');await click('重试');
  expect(toastErrors.mock.calls.filter(([operation])=>operation==='读取 Client 列表失败')).toHaveLength(1);
  expect(toastErrors).toHaveBeenCalledWith('读取 Client 列表失败',expect.objectContaining({description:'找不到指定记录。'}));
});
it('deduplicates the same detail error across automatic polls',async()=>{
  let missing=false;vi.useFakeTimers();
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.endsWith('/capabilities')?Response.json({diagnostics:true,certificate_import:true,certificate_issuing:false}):url.includes('/clients?')?Response.json({items:[managed],total:1,page:1,page_size:20}):missing?Response.json({error:{message:'找不到指定记录。'}},{status:404}):Response.json(managed)));
  await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));await click(managed.address);
  missing=true;await act(async()=>{await vi.advanceTimersByTimeAsync(15000);});
  expect(toastErrors.mock.calls.filter(([operation])=>operation==='读取 Client 配置失败')).toHaveLength(1);
});
it('keeps the original request and close protection for unknown recovery responses with Client data',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>Response.json(options?.method==='POST'?{...managed,request_status:'unknown',message:'原请求仍在核实'}:url.endsWith('/capabilities')?{diagnostics:true,certificate_issuing:false,certificate_import:true}:{items:[],total:0,page:1,page_size:20})));
  await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));await click('添加服务'); await click('下一步');await fill('IP 地址','192.168.10.25');await click('保存并下一步');
  expect(sessionStorage.getItem('client-onboarding:request:test-admin')).not.toBeNull();
  const closeButton=document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!;await act(async()=>closeButton.click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.body.textContent).toContain('查询原请求');
});
it('shows numeric validation at its field and clears it when that field is corrected',async()=>{
  await act(async()=>react.render(<ClientEditor busy={false} onClose={vi.fn()} onSave={vi.fn()}/>));
  await fill('IP 地址','192.168.10.25');await fill('服务端口','0');await click('保存并下一步');
  const field=[...document.querySelectorAll('label')].find(label=>label.firstElementChild?.textContent==='服务端口')!;
  expect(field.querySelector('[role="alert"]')?.textContent).toContain('1–65535');await fill('服务端口','18443');expect(field.querySelector('[role="alert"]')).toBeNull();
});

const cert = (fingerprint: string) => ({issuer:'Test CA',serial:fingerprint,fingerprint256:fingerprint,not_before:'2020-01-01T00:00:00Z',not_after:'2099-01-01T00:00:00Z',revoked:false});
const certified: ManagedClient = {...managed,data_certificate_id:'data-cert',control_certificate_id:'control-cert',certificates:[{id:'data-cert',created_at:managed.updated_at,purpose:'data',status:'complete',certificate_ref:'data-v1',trust_ref:'ca-v1',certificate:cert('data-fingerprint')},{id:'control-cert',created_at:managed.updated_at,purpose:'control',status:'complete',certificate_ref:'control-v1',trust_ref:'ca-v1',certificate:cert('control-fingerprint')}]};
it('checks completion from real certificate, current installation and both converged links rather than navigation or downloads',()=>{
  expect(clientStepCompletion(managed)).toEqual({configuration:true,certificates:false,installation:false,verification:false});
  expect(clientStepCompletion(certified)).toEqual({configuration:true,certificates:true,installation:false,verification:false});
  const online:ManagedClient={...certified,installation:{ready:true,reason:'当前控制节点已联机',observed_at:managed.updated_at,control_version:1,verification:'current-control-identity',data_plane_verified:false}};
  expect(clientStepCompletion(online)).toEqual({configuration:true,certificates:true,installation:true,verification:false});
  expect(clientStepCompletion({...online,control_version:2}).installation).toBe(false);
  expect(clientStepCompletion({...online,links:['business-to-client','client-to-business'].map(direction=>({direction,connection_id:direction,status:'converged',desired_revision:1,last_converged_revision:1,active_operation_id:null}))}).verification).toBe(true);
  expect(clientStepCompletion({...online,certificates:online.certificates.map(c=>({...c,certificate:{...c.certificate!,revoked:true}}))}).certificates).toBe(false);
});
it('renders persistent step numbers with checks underneath and no clickable step shortcuts',async()=>{
  await act(async()=>react.render(<OnboardingSteps current="installation" completed={{configuration:true,certificates:true,installation:false,verification:false}}/>));
  const steps=[...host.querySelectorAll('li')];expect(steps).toHaveLength(5);expect(host.querySelector('button,a')).toBeNull();
  expect(steps[0].children[1].textContent).toBe('1');expect(steps[1].children[1].textContent).toBe('2');expect(steps[1].children[2].querySelector('svg')).not.toBeNull();
  expect(steps[3].querySelector('svg')).toBeNull();expect(host.querySelectorAll('[data-flowing="true"]')).toHaveLength(3);
});
it('restores the first unfinished step, blocks next until the current control node is online and respects going back',async()=>{
  let node:ManagedClient={...certified,installation:{ready:false,reason:'尚未收到当前身份心跳',observed_at:null,control_version:1,verification:'current-control-identity',data_plane_verified:false}};
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url.endsWith('/capabilities')?{diagnostics:true,certificate_import:true,certificate_issuing:true}:url.includes('/clients?')?{items:[node],total:1,page:1,page_size:20}:node)));
  await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));await click('接入配置');
  expect(document.querySelector('[aria-label="安装配置"]')?.textContent).toContain('尚未收到当前身份心跳');
  const next=()=>[...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='下一步')!;
  expect(next().disabled).toBe(true);
  node={...node,installation:{...node.installation!,ready:true,reason:'控制节点已联机',observed_at:new Date().toISOString()}};
  await click('检查控制节点联机');expect(next().disabled).toBe(false);await click('下一步');expect(document.querySelector('[aria-label="Client 服务配置"] nav [aria-current="step"]')?.textContent).toContain('5');
  await click('上一步');await click('上一步');expect(document.querySelector('[aria-label="Client 证书"]')).not.toBeNull();
  await click('刷新');expect(document.querySelector('[aria-label="Client 证书"]')).not.toBeNull();
});
it('keeps unknown-operation recovery reachable when earlier installation readiness is no longer confirmed',async()=>{
  const node:ManagedClient={...certified,status:'unknown',links:[{direction:'business-to-client',connection_id:'connection',status:'unknown',desired_revision:1,last_converged_revision:null,active_operation_id:'operation'}]};
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url.endsWith('/capabilities')?{diagnostics:true,certificate_import:true,certificate_issuing:true}:url.includes('/clients?')?{items:[node],total:1,page:1,page_size:20}:node)));
  await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));await click('接入配置');
  expect(document.querySelector('[aria-label="安装配置"]')).not.toBeNull();expect(document.querySelector('[aria-label="原操作核实"]')?.textContent).toContain('核实结果');
});

it('defaults to server generation and never generates until the explicit button is clicked',async()=>{
  const onGenerate=vi.fn(),onUpload=vi.fn();
  await act(async()=>react.render(<ClientCertificate address="192.168.10.25" capabilities={{diagnostics:true,certificate_issuing:true,certificate_generation:true,certificate_import:true}} busy={false} onClose={vi.fn()} onUpload={onUpload} onGenerate={onGenerate} generation={{allowed:true}}/>));
  expect(document.querySelector('input[type="file"]')).toBeNull();expect(onGenerate).not.toHaveBeenCalled();expect(onUpload).not.toHaveBeenCalled();
  await click('生成并下载部署包');expect(onGenerate).toHaveBeenCalledOnce();expect(onUpload).not.toHaveBeenCalled();
});
it('prepares uploaded public files locally and reads/sends them only after an explicit upload',async()=>{
  const onUpload=vi.fn(),read=vi.fn(async()=> '-----BEGIN CERTIFICATE-----\npublic\n-----END CERTIFICATE-----');
  await act(async()=>react.render(<ClientCertificate address="192.168.10.25" capabilities={{diagnostics:true,certificate_issuing:false,certificate_generation:false,certificate_import:true}} busy={false} onClose={vi.fn()} onUpload={onUpload}/>));
  const mode=[...document.querySelectorAll('label')].find(field=>field.firstElementChild?.textContent==='证书准备方式')!.querySelector('button')!;
  await chooseSelect(mode,'upload');const file=new File(['public'],'client.crt');Object.defineProperty(file,'text',{value:read});
  const picker=document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async()=>{Object.defineProperty(picker,'files',{value:[file]});picker.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(read).not.toHaveBeenCalled();expect(onUpload).not.toHaveBeenCalled();await click('上传证书');
  expect(read).toHaveBeenCalledOnce();expect(onUpload).toHaveBeenCalledWith({action:'import',purpose:'data',pem:expect.stringContaining('BEGIN CERTIFICATE')});
});
it('generates both certificates once and downloads private material only as a protected attachment',async()=>{
  const NativeURL=URL,createObjectURL=vi.fn(()=> 'blob:protected-package'),revokeObjectURL=vi.fn();
  vi.stubGlobal('URL',class extends NativeURL {static createObjectURL=createObjectURL;static revokeObjectURL=revokeObjectURL;});
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const delivered:ManagedClient={...certified,certificate_generation:{allowed:true},certificate_delivery:{id:'delivery-1',expires_at:'2099-01-01T00:00:00Z',status:'ready',download_available:true}};
  let generated=false;
  const fetcher=vi.fn(async(url:string,options?:RequestInit)=>{
    if(url.endsWith('/capabilities'))return Response.json({diagnostics:true,certificate_issuing:true,certificate_generation:true,certificate_import:true});
    if(options?.method==='POST'){
      expect(url).toBe('/api/service-connections/clients/client-id/certificates/generate');expect(JSON.parse(String(options.body))).toEqual({});
      const pending=JSON.parse(sessionStorage.getItem('client-onboarding:request:test-admin')!);expect(pending).toMatchObject({kind:'generate',body:{}});
      generated=true;return Response.json(delivered);
    }
    if(url.includes('file=generated'))return new Response(new Blob(['-----BEGIN PRIVATE KEY-----\ntest-only-package-material\n-----END PRIVATE KEY-----'],{type:'application/gzip'}));
    return Response.json(url.includes('/clients?')?{items:[generated?delivered:{...managed,certificate_generation:{allowed:true}}],total:1,page:1,page_size:20}:generated?delivered:{...managed,certificate_generation:{allowed:true}});
  });
  vi.stubGlobal('fetch',fetcher);await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));await click('接入配置');await click('生成或上传证书');
  expect(fetcher.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(0);await click('生成并下载部署包');
  expect(fetcher.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(1);
  expect(fetcher.mock.calls.some(([url,options])=>url.includes('file=generated&delivery_id=delivery-1')&&new Headers(options?.headers).get('Authorization')==='Bearer test')).toBe(true);
  expect(createObjectURL).toHaveBeenCalledOnce();expect(sessionStorage.getItem('client-onboarding:request:test-admin')).toBeNull();
  expect(document.body.textContent).not.toContain('test-only-package-material');
  expect(document.querySelector('[aria-label="Client 服务配置"] nav [aria-current="step"]')?.textContent).toContain('3');
});

it('requires explicit generation capability and honors deployment rotation policy without mistaking denied downloads for expiry',async()=>{
  const onGenerate=vi.fn();
  await act(async()=>react.render(<ClientCertificate address="192.168.10.25" capabilities={{diagnostics:true,certificate_issuing:true,certificate_import:true}} generation={{allowed:true}} busy={false} onClose={vi.fn()} onUpload={vi.fn()} onGenerate={onGenerate}/>));
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='生成并下载部署包')?.disabled).toBe(true);
  await act(async()=>react.render(<ClientCertificate address="192.168.10.25" capabilities={{diagnostics:true,certificate_issuing:true,certificate_generation:true,certificate_import:true}} generation={{allowed:false,reason:'请在维护流程轮换已部署身份'}} delivery={{id:'delivery',status:'ready',download_available:false,expires_at:'2099-01-01T00:00:00Z',reason:'只允许原生成管理员下载'}} busy={false} onClose={vi.fn()} onUpload={vi.fn()} onGenerate={onGenerate}/>));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('只允许原生成管理员下载');expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('已过期');
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='生成并下载部署包')?.disabled).toBe(true);expect(onGenerate).not.toHaveBeenCalled();
});
it('keeps generated identities after attachment failure and retries only the protected download',async()=>{
  const NativeURL=URL,createObjectURL=vi.fn(()=> 'blob:retry-package');vi.stubGlobal('URL',class extends NativeURL {static createObjectURL=createObjectURL;static revokeObjectURL=vi.fn();});vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const delivered:ManagedClient={...certified,certificate_generation:{allowed:true},certificate_delivery:{id:'delivery-retry',expires_at:'2099-01-01T00:00:00Z',status:'ready',download_available:true}};
  let generated=false,downloads=0;
  const fetcher=vi.fn(async(url:string,options?:RequestInit)=>{
    if(url.endsWith('/capabilities'))return Response.json({diagnostics:true,certificate_issuing:true,certificate_generation:true,certificate_import:true});
    if(options?.method==='POST'){generated=true;return Response.json(delivered);}
    if(url.includes('file=generated'))return ++downloads===1 ? Response.json({error:{message:'下载暂时中断'}},{status:503}) : new Response(new Blob(['package'],{type:'application/gzip'}));
    const record=generated?delivered:{...managed,certificate_generation:{allowed:true}};return Response.json(url.includes('/clients?')?{items:[record],total:1,page:1,page_size:20}:record);
  });
  vi.stubGlobal('fetch',fetcher);await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));await click('接入配置');await click('生成或上传证书');await click('生成并下载部署包');
  expect(toastErrors).toHaveBeenCalledWith('下载证书部署包失败',expect.objectContaining({description:'下载暂时中断'}));expect(sessionStorage.getItem('client-onboarding:request:test-admin')).toBeNull();
  expect(document.querySelector('[aria-label="Client 服务配置"] nav [aria-current="step"]')?.textContent).toContain('3');await click('下载部署包');
  expect(fetcher.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(1);expect(downloads).toBe(2);expect(createObjectURL).toHaveBeenCalledOnce();
});

it('opens the full four-step workspace in one guarded dialog and returns from certificate preparation without stacking dialogs',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url.endsWith('/capabilities')?{diagnostics:true,certificate_import:true,certificate_issuing:true,certificate_generation:true}:url.includes('/clients?')?{items:[managed],total:1,page:1,page_size:20}:managed)));
  await act(async()=>react.render(<Manager actor="test-admin" client={new AdminClient('/api','test')}/>));await click('接入配置');
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);expect(document.querySelector('[role="dialog"] [aria-label="Client 服务配置"]')).not.toBeNull();
  expect(document.querySelector('[role="dialog"] nav')?.textContent).toContain('测试与启用');await click('生成或上传证书');
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);expect(document.querySelector('[aria-label="Client 服务配置"]')).toBeNull();expect(document.querySelector('[role="dialog"] input[type="file"]')).toBeNull();
  const mode=[...document.querySelectorAll('label')].find(field=>field.firstElementChild?.textContent==='证书准备方式')!.querySelector('button')!;await chooseSelect(mode,'upload');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('下载后使用 sh 脚本文件名 运行');await click('取消');
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);expect(document.querySelector('[aria-label="Client 服务配置"]')).not.toBeNull();expect(document.activeElement?.textContent).toContain('接入配置');
});

it('selects a service category before configuration without sending a Client request for Model',async()=>{
  const onSave=vi.fn(), onClose=vi.fn();
  await act(async()=>react.render(<ClientEditor selectCategory busy={false} onClose={onClose} onSave={onSave}/>));
  expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('1');
  expect(document.querySelector('[role="dialog"] input')).toBeNull();
  const select=()=>document.querySelector<HTMLButtonElement>('[role="dialog"] [role="combobox"]')!;
  await chooseSelect(select(),'model');
  expect(document.body.textContent).toContain('请在业务管理端配置 Model 服务');
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='下一步')!.disabled).toBe(true);
  expect(onSave).not.toHaveBeenCalled();
  await chooseSelect(select(),'client');await click('下一步');
  expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('2');
  await fill('IP 地址','192.168.10.25');await click('上一步');await click('取消');
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();await click('继续编辑');
  await click('下一步');expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('192.168.10.25');
  await fill('IP 地址','');await click('上一步');await click('取消');
  expect(onClose).toHaveBeenCalledOnce();expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});
