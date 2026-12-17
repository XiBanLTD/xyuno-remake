// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { BillingWalletPage } from '../live/domains/billing/billing-wallet';
const query = {account_id:'target',tenant_id:'tenant',ledger_entry_id:'42',work_order_id:'order-7',view:'wallet'};
vi.mock('../live/infra/query',()=>({useQuery:()=>[query,vi.fn()]}));
vi.mock('../live/auth/session',()=>({useAdmin:()=>({token:'operator',profile:{id:'admin'}})}));
vi.mock('@tanstack/react-router',()=>({Link:({children,search}:{children:React.ReactNode;search:Record<string,string>})=><a href={'/?'+new URLSearchParams(search)}>{children}</a>}));
test('reads the target wallet and only confirms the exact entry in the same tenant, preserving the order return', async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  let tenant='tenant',entry='other';
  let amount=1000001;
  const fetcher=vi.fn(async(_url:string)=>_url.includes('/work-orders/') ? Response.json({id:'order-7',source:'credit_grant',state:'completed',conclusion:'approved',account_id:'target',tenant_id:'tenant',result:{order_id:'order-7',account_id:'target',tenant_id:'tenant',billing_user_id:'upstream',entry_id:'42',amount_microcredits:1000001}}) : Response.json({account:{id:'target',tenant_id:tenant,upstream_user_id:'upstream'},wallet:{balance:1000001,available:1000001,held:0},executions:{items:[]},ledger:{items:[{id:entry,amount,kind:'credit',tenant_id:'tenant',user_id:'upstream',operation_id:'adjust:admin-credit-order:order-7',metadata:{account_id:'target',order_id:'order-7'}}]}}));
  vi.stubGlobal('fetch',fetcher);
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  try {
    await act(async()=>root.render(<BillingWalletPage/>));
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('account_id=target');
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('ledger_entry_id=42');
    expect(host.textContent).toContain('尚未核实对应入账流水');
    expect(host.querySelector('a')?.href).toContain('record=order-7');
    const refresh=async()=>{const b=[...host.querySelectorAll('button')].find(b=>b.textContent==='查询钱包')!;await act(async()=>b.click());};
    entry='42';await refresh();
    expect(host.textContent).toContain('已核实目标钱包对应流水：42·1.000001 积分');
    amount=2000000;await refresh();expect(host.textContent).toContain('尚未核实对应入账流水');
    amount=1000001;tenant='different';await refresh();
    expect(host.textContent).toContain('尚未核实对应入账流水');
    expect(host.textContent).not.toContain('已核实目标钱包');
  } finally {await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
