// @vitest-environment jsdom
import './ui-controls';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { BillingWalletPage } from '../live/domains/billing/billing-wallet';
const query = {account_id:'target',tenant_id:'tenant',ledger_entry_id:'42',from_usage_id:'usage-7',source:'model-usage-list',usage_view:'tokens',model:'model-a',view:'wallet'};
vi.mock('../live/infra/query',()=>({useQuery:()=>[query,vi.fn()]}));
vi.mock('../live/auth/session',()=>({useAdmin:()=>({token:'operator',profile:{id:'admin'}})}));
vi.mock('@tanstack/react-router',()=>({Link:({children,search}:{children:React.ReactNode;search:Record<string,string>})=><a href={'/?'+new URLSearchParams(search)}>{children}</a>}));
test('reads the target wallet and only confirms the exact entry in the same tenant, preserving the usage return', async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  let tenant='tenant',entry='other';
  let amount=1000001;
  const fetcher=vi.fn(async(_url:string)=>_url.includes('/billing/request?') ? Response.json({id:'usage-7',account_id:'target',tenant_id:'tenant',user_id:'upstream',ledger:[{id:'42',kind:'settle',amount:1000001,held_change:-10}]}) : Response.json({account:{id:'target',tenant_id:tenant,upstream_user_id:'upstream'},wallet:{balance:1000001,available:1000001,held:0},executions:{items:[]},ledger:{items:[{id:entry,amount,held_change:-10,kind:'settle',tenant_id:'tenant',user_id:'upstream'}]}}));
  vi.stubGlobal('fetch',fetcher);
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  try {
    await act(async()=>root.render(<BillingWalletPage/>));
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('account_id=target');
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('ledger_entry_id=42');
    expect(host.textContent).toContain('未核实对应调用流水');
    expect(host.querySelector('a')?.href).toContain('usage_id=usage-7');
    expect(host.querySelector('a')?.href).toContain('view=tokens');
    expect(host.querySelector('a')?.href).toContain('source=model-usage-list');
    expect(host.querySelector('a')?.href).not.toContain('account_id=target');
    const refresh=async()=>{const b=[...host.querySelectorAll('button')].find(b=>b.textContent==='查询钱包')!;await act(async()=>b.click());};
    entry='42';await refresh();
    expect(host.textContent).toContain('已核实目标钱包对应流水：42·1.000001 积分');
    amount=2000000;await refresh();expect(host.textContent).toContain('未核实对应调用流水');
    amount=1000001;tenant='different';await refresh();
    expect(host.textContent).toContain('未核实对应调用流水');
    expect(host.textContent).not.toContain('已核实目标钱包');
  } finally {await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
