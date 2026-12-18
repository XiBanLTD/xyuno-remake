// @vitest-environment jsdom
import {Link,RouterContextProvider,createMemoryHistory,createRouter} from '@tanstack/react-router';
import { beforeAll,expect,test} from 'vitest';
import {router, preloadPages } from '@/app/router';
// Module pages are lazy; load them once so page switches render within the usual tick.
beforeAll(() => preloadPages(), 60000);
test('credit order wallet location survives the real router and back navigation',async()=>{
 const history=createMemoryHistory({initialEntries:['/work-orders?source=credit_grant&record=order-7']});
 const app=createRouter({routeTree:router.routeTree,history});await app.load();
 const search={view:'wallet',account_id:'target',tenant_id:'tenant',ledger_entry_id:'42',work_order_id:'order-7'};
 await app.navigate({to:'/$module',params:{module:'billing'},search});
 expect(app.state.matches.at(-1)?.search).toMatchObject(search);
 await app.navigate({to:'/$module',params:{module:'billing'},search:{...search,ledger_entry_id:undefined}});
 expect(app.state.matches.at(-1)?.search.ledger_entry_id).toBeUndefined();
 history.back();await app.load();expect(app.state.matches.at(-1)?.search).toMatchObject(search);
});

test('a real wallet link keeps numeric entry through forward, reload, and return',async()=>{
 const {act}=await import('react');
 const {createRoot}=await import('react-dom/client');
 const history=createMemoryHistory({initialEntries:['/work-orders?source=credit_grant&record=order-7']});
 const app=createRouter({routeTree:router.routeTree,history});await app.load();
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const search={view:'wallet',account_id:'target',tenant_id:'tenant',ledger_entry_id:'42',work_order_id:'order-7'};
 try {
   await act(async()=>root.render(<RouterContextProvider router={app}><Link to="/$module" params={{module:"billing"}} search={search}>查看目标钱包与对应流水</Link></RouterContextProvider>));
   const link=host.querySelector('a')!;expect(new URL(link.href).searchParams.get('ledger_entry_id')).toBe(JSON.stringify('42'));
   await act(async()=>{link.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0}));});
   await app.load();expect(app.state.matches.at(-1)?.search).toMatchObject(search);
   const reloaded=createRouter({routeTree:router.routeTree,history:createMemoryHistory({initialEntries:[history.location.href]})});
   await reloaded.load();expect(reloaded.state.matches.at(-1)?.search).toMatchObject(search);
   await act(async()=>{history.back();await app.load();});expect(app.state.matches.at(-1)?.search.record).toBe('order-7');
   await act(async()=>{history.forward();await app.load();});expect(app.state.matches.at(-1)?.search).toMatchObject(search);
 } finally {await act(async()=>root.unmount());host.remove();}
});
