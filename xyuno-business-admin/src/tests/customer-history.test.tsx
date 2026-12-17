// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { CustomerHistory } from '@/live/domains/accounts/customer-history';
const read = vi.hoisted(()=>vi.fn());
const auth = vi.hoisted(()=>({profile:{role:"superadmin"}}));
vi.mock("@/live/auth/session",()=>({useAdmin:()=>auth}));
vi.mock('@/live/infra/resource',()=>({useResourceRead:read}));
vi.mock('@/live/infra/query',()=>({useQuery:()=>[{record:'u/1',tenant_id:'t1',q:'张',cursor:'page2'}]}));
vi.mock('@tanstack/react-router',()=>({Link:({children,params,search}: {children:ReactNode;params:{module:string};search:Record<string,string>})=><a href={'/'+params.module+'?'+new URLSearchParams(search)}>{children}</a>}));
test('history preserves review rounds and distinct report parties, carries exact account return context',async()=>{
  read.mockReturnValue({data:{items:[{kind:'review',id:'r1',status:'rejected',round:1,work_order_id:'o1'},{kind:'review',id:'{"cursor":"internal"}',status:'approved',round:'550e8400-e29b-41d4-a716-446655440000',review_id:'audit-2',work_order_id:'o2'},{kind:'report',id:'rep',status:'resolved',reporter_id:'reporter',target_account_id:'u/1',conclusion:'dismissed'}]},loading:false,refresh:vi.fn()});
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  try {
    await act(async()=>root.render(<CustomerHistory account={{id:'u/1',tenant_id:'t1'}}/>));
    expect(read.mock.calls.at(-1)?.[0]).toBe('product/accounts/u%2F1/history?limit=20');
    expect(host.textContent).toContain('第 1 轮');expect(host.textContent).toContain('审核编号 audit-2');expect(host.textContent).not.toContain('internal');expect(host.textContent).not.toContain('550e8400');
    expect(host.textContent).toContain('举报人：reporter');expect(host.textContent).toContain('被举报账号：u/1');
    const link=new URL(host.querySelector('a')!.href);
    expect(link.searchParams.get('record')).toBe('o1');
    expect(link.searchParams.get('return_account_id')).toBe('u/1');
    expect(JSON.parse(link.searchParams.get('return_account_query')!)).toMatchObject({q:'张',cursor:'page2'});
  } finally {await act(async()=>root.unmount());host.remove();}
});

test('cross-tenant case links use case tenant while return keeps original account, only superadmin sees tenant label',async()=>{
 read.mockReturnValue({data:{items:[{kind:'report',id:'rep-cross',tenant_id:'case-tenant',work_order_id:'case-1',publication_id:'pub-1',reporter_id:'u/1',target_account_id:'target-1'}]},loading:false});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try {
  auth.profile.role='superadmin';
  await act(async()=>root.render(<CustomerHistory account={{id:'u/1',tenant_id:'t1'}}/>));
  expect(host.textContent).toContain('案件租户：case-tenant');
  for(const anchor of host.querySelectorAll('a')) {
   const link=new URL(anchor.href);
   expect(link.searchParams.get('tenant_id')).toBe('case-tenant');
   expect(link.searchParams.get('return_account_id')).toBe('u/1');
   expect(link.searchParams.get('return_account_tenant')).toBe('t1');
  }
  auth.profile.role='admin';
  await act(async()=>root.render(<CustomerHistory account={{id:'u/1',tenant_id:'t1'}}/>));
  expect(host.textContent).not.toContain('案件租户：');
 } finally {await act(async()=>root.unmount());host.remove();auth.profile.role='superadmin';}
});
test('switching accounts resets the history cursor',async()=>{
 read.mockReturnValue({data:{items:[],next_cursor:'next-page'},loading:false});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try {
  await act(async()=>root.render(<CustomerHistory account={{id:'first',tenant_id:'t1'}}/>));
  await act(async()=>[...host.querySelectorAll('button')].find(button=>button.textContent==='下一页')!.click());
  expect(read.mock.calls.at(-1)?.[0]).toContain('cursor=next-page');
  await act(async()=>root.render(<CustomerHistory account={{id:'second',tenant_id:'t2'}}/>));
  expect(read.mock.calls.at(-1)?.[0]).toBe('product/accounts/second/history?limit=20');
 } finally {await act(async()=>root.unmount());host.remove();}
});

test('conclusions use work-order terms and matching state is not repeated',async()=>{
 read.mockReturnValue({data:{items:[{kind:'report',id:'r1',status:'resolved',conclusion:'dismissed',work_order_id:'o1'},{kind:'report',id:'r2',status:'resolved',conclusion:'upheld',work_order_id:'o2'},{kind:'review',id:'r3',status:'approved',conclusion:'approved',work_order_id:'o3'},{kind:'review',id:'r4',status:'pending',conclusion:'rejected',work_order_id:'o4'}]},loading:false});
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try {
  await act(async()=>root.render(<CustomerHistory account={{id:'u1',tenant_id:'t1'}}/>));
  expect(host.textContent).toContain('结论：举报不成立');
  expect(host.textContent).toContain('结论：举报成立');
  expect(host.textContent).toContain('结论：审核驳回');
  const approved=host.querySelectorAll('li')[2];
  expect(approved.textContent).toContain('已通过');
  expect(approved.textContent).not.toContain('结论：');
  expect(host.textContent).not.toContain('dismissed');
 } finally {await act(async()=>root.unmount());host.remove();}
});
