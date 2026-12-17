// @vitest-environment jsdom
import './ui-controls';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,test,vi} from 'vitest';
const state=vi.hoisted(()=>({version:'v1',role:'superadmin',query:{} as Record<string,string>,patch:vi.fn(),paths:[] as string[],loading:false,error:'',items:[] as Record<string,unknown>[]}));
const record={id:'a',tenant_id:'t',account_id:'u',service_code:'query_security_check_pro',raw:{source:'realtime_guardrail',direction:undefined as string|undefined},link_evidence:{direction:undefined as string|undefined}};
vi.mock('@/live/auth/session',()=>({useAdmin:()=>({profile:{role:state.role},target:{version:state.version}})}));
vi.mock('@/live/infra/query',()=>({useQuery:()=>[state.query,state.patch]}));
vi.mock('@/live/security-audit-data',()=>({useAuditDemo:()=>false,useAuditData:(path:string)=>{state.paths.push(path);return path.startsWith('/records/')?{data:record,loading:false,error:''}:{data:{items:state.items},loading:state.loading,error:state.error,refresh:vi.fn()};}}));
vi.mock('@/components/shared/dialog',()=>({GuardedDialog:({children}:{children:React.ReactNode})=><div>{children}</div>}));
vi.mock('@tanstack/react-router',()=>({Link:({params,search,children}:any)=><a href={'/'+params.module+'?'+new URLSearchParams(search)}>{children}</a>}));
import {RecordDetail} from '@/live/security-audit';
const review={id:'r',audit_record_id:'a',tenant_id:'t',account_id:'u',direction:'input',state:'confirmed',reason:'人工核实理由'};
test('人工摘要仅对v1专岗读取，核实后唯一定位，失败不显示旧结论',async()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 const host=document.createElement('div');const root=createRoot(host);
 const render=()=>act(async()=>root.render(<RecordDetail id="a" close={()=>{}}/>));
 try {
  for(const [version,role] of [['v0','superadmin'],['v1','admin']]){state.version=version;state.role=role;state.paths=[];await render();expect(state.paths.some(p=>p.startsWith('/risk-reviews'))).toBe(false);}
  state.version='v1';state.role='superadmin';state.items=[];await render();expect(host.textContent).toContain('暂无已核实');expect(host.querySelector('button')).toBeNull();
  state.query={account_id:'old-account',tenant_id:'old-tenant',risk_page:'8',audit_q:'keep'};state.items=[review];await render();expect(host.textContent).toContain('已确认风险');expect(host.textContent).toContain('人工核实理由');
  await act(async()=>host.querySelector('button')!.click());expect(state.patch).toHaveBeenLastCalledWith(expect.objectContaining({risk_review_id:'r',audit_record_id:'a',risk_page:undefined,account_id:undefined,tenant_id:undefined}));
  state.query={risk_return_id:'r',account_id:'original',risk_page:'7'};await render();expect(host.querySelectorAll('button')).toHaveLength(1);expect(host.textContent).toContain('返回原复核工单');await act(async()=>host.querySelector('button')!.click());expect(state.patch.mock.lastCall?.[0]).not.toHaveProperty('account_id');expect(state.patch.mock.lastCall?.[0]).not.toHaveProperty('risk_page');
  for(const source of [record.raw,record.link_evidence]){source.direction='output';await render();expect(host.querySelector('button')).toBeNull();source.direction=undefined;}
  for(const field of ['tenant_id','account_id','direction','audit_record_id']){state.items=[{...review,[field]:'wrong'}];await render();expect(host.querySelector('button')).toBeNull();}
  state.items=[review];state.error='读取失败';await render();expect(host.textContent).not.toContain('人工核实理由');expect(host.querySelector('button')).toBeNull();
  state.error='';state.loading=true;await render();expect(host.querySelector('button')).toBeNull();
 }finally{await act(async()=>root.unmount());}
});
