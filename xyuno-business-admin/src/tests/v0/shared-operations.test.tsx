// @vitest-environment jsdom
import { act } from "react";
import { webcrypto } from "node:crypto";
import { createRoot, type Root } from "react-dom/client";
import { createRootRoute, createRouter, createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { adminTargets, defaultAdminTarget, selectAdminTarget } from "@/live/infra/target";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "isolated-old-token", profile: { role: "superadmin" } }) }));
vi.mock("@/live/domains/support/ticket-events", () => ({ useTicketEvents: () => "live", TicketRealtimeStatus: () => <p>实时消息已连接</p> }));
vi.mock("@/live/domains/content/preview", () => ({ WorkPreview: ({row}: {row:{snapshot?:{name?:string}}}) => <p>共享作品预览 {row.snapshot?.name}</p> }));
import { OperationsPage } from "@/live/shared/operations/page";
import { adaptLegacyOperationList, legacyOperationActions, legacyOperationListPath, legacyOperationRow } from "@/live/compat/v0/shared-operations";
let host: HTMLDivElement, root: Root;
const calls: {path:string; method:string; body:unknown; key:string|null}[]=[];
beforeEach(() => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true, ResizeObserver:class {observe(){} unobserve(){} disconnect(){}}, PointerEvent:MouseEvent});
  vi.stubGlobal("crypto",webcrypto);
  window.matchMedia=vi.fn().mockImplementation(()=>({matches:false,addEventListener(){},removeEventListener(){}}));
  window.scrollTo=vi.fn(); HTMLElement.prototype.scrollIntoView=vi.fn();
  selectAdminTarget({...adminTargets[0],configured:true}); calls.length=0;
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();selectAdminTarget(defaultAdminTarget);vi.unstubAllGlobals();});
async function mount(module:string, entry="/") {
  const app=createRouter({routeTree:createRootRoute({validateSearch:s=>s,component:()=> <OperationsPage module={module}/>}),history:createMemoryHistory({initialEntries:[entry]})});
  await act(async()=>root.render(<RouterProvider router={app}/>)); await tick();return app;
}
async function tick(){await act(async()=>{await new Promise(resolve=>setTimeout(resolve,15));});}
async function click(text:string){const el=[...document.querySelectorAll("button")].find(b=>b.textContent?.trim()===text);expect(el,text).toBeTruthy();await act(async()=>el!.click());await tick();}
function respond(handler:(path:string,method:string,body:unknown)=>unknown){vi.stubGlobal("fetch",vi.fn(async (url,init)=>{const request={path:String(url),method:init?.method||"GET",body:init?.body?JSON.parse(init.body):undefined,key:new Headers(init?.headers).get("Idempotency-Key")};calls.push(request);return Response.json(handler(request.path,request.method,request.body));}));}

test("v0 mounts the full support dialog, preserves read/reply transport and blocks dirty dismissal",async()=>{
  const ticket={id:"t1",subject:"共享客服",account_name:"旧用户",status:"open",messages:[{id:"m1",author_role:"user",text:"问题",created_at:"2026-11-29T00:00:00Z"}]};
  respond(path=>path.includes("/tickets/t1")?ticket:{items:[ticket],next_cursor:"old/+="});
  await mount("tickets");expect(host.textContent).toContain("旧用户");expect(host.textContent).not.toContain("金额");
  expect(host.querySelector('[aria-label^="筛选状态"]')).toBeNull();
  await click("查看对话");const dialog=document.querySelector('[role="dialog"]')!;
  expect(dialog).toBeTruthy();expect(dialog.textContent).toContain("问题");expect(dialog.textContent).not.toContain("关联审核工单");
  const area=dialog.querySelector("textarea")!;
  // 回复待决记录由 crypto.subtle.digest 异步恢复，期间输入框锁定且关闭被拦截；act 不会等待，负载下须轮询到解锁。
  await vi.waitFor(()=>expect(area.disabled).toBe(false),{timeout:5000});
  await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area,"待发送");area.dispatchEvent(new Event("input",{bubbles:true}));});
  await act(async()=>{dialog.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));});await tick();
  expect(document.body.textContent).toContain("有未保存的修改");
  await click("继续编辑");expect(area.value).toBe("待发送");
  expect(calls.every(c=>c.path.startsWith("/business-targets/v0/product/tickets"))).toBe(true);
});

test("v0 reviews keep the single-status API, attach publication work orders and read authorized stats without v1 facets",async()=>{
  const review={id:"r1",status:"pending",snapshot:{name:"旧作品",content:{text:"正文"}},publication_id:"p1"};
  const listPath="/business-targets/v0/product/reviews?limit=10&status=pending";
  const linksPath="/business-targets/v0/product/review-links?ids=r1";
  respond(path=>{
    if(path===linksPath) return {items:[{id:"r1",work_order_id:"work-order-1",can_open_work_order:true}]};
    if(path==="/business-targets/v0/product/reviews/r1") return review;
    if(path==="/business-targets/v0/product/publications/p1/stats") return {likes:12,collections:3};
    expect(path).toBe(listPath);
    return {items:[review],next_cursor:null};
  });
  await mount("reviews");
  expect(host.textContent).not.toContain("待统计");expect(host.textContent).not.toContain("正文大小");
  expect(calls.map(call=>call.path)).toEqual([listPath,linksPath]);
  expect(host.querySelector('th[aria-sort]')).toBeNull();expect(host.querySelector('button[aria-label^="筛选申请可见范围"]')).toBeNull();
  const orderLink=host.querySelector<HTMLAnchorElement>('a[href*="work-orders"]');
  expect(orderLink?.textContent).toContain("旧作品");
  expect(orderLink?.getAttribute("href")).toContain("source=publication");
  expect(orderLink?.getAttribute("href")).toContain("record=work-order-1");
  await click("查看快照");const dialog=document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("共享作品预览 旧作品");
  expect(dialog.textContent).not.toContain("审核作品");
  expect(dialog.querySelector('a[href*="record=work-order-1"]')?.textContent).toContain("处理审核工单");
  expect(calls.filter(call=>call.path===linksPath)).toHaveLength(2);
  expect(calls.filter(call=>call.path==="/business-targets/v0/product/publications/p1/stats")).toHaveLength(1);
  expect(calls.every(call=>call.method==="GET" && !call.path.includes("statuses=") && !call.path.includes("sort=") && !call.path.includes("filter_"))).toBe(true);
});

test("v0 money remains raw and existing participation decision keeps the original replay identity",async()=>{
  const row={id:"part_1",review_status:"pending",account_name:"申请人",activity_id:"a1"};
  respond((_path,method)=>method==="POST"?{...row,review_status:"approved"}:{items:[row],next_cursor:null});
  await mount("participations");await click("通过审核");
  const form=document.querySelector('[role="dialog"] form')!;expect(form).toBeTruthy();
  await act(async()=>form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));await tick();
  const write=calls.find(c=>c.method==="POST")!;
  expect(write.path).toBe("/business-targets/v0/product/participations/part_1/decision");
  expect(write.body).toEqual({status:"approved",reason:""});expect(write.key).toBeTruthy();
  expect(calls.filter(c=>c.method==="POST")).toHaveLength(1);
});

test("legacy adapter rejects malformed successful lists and never invents v1 capabilities",()=>{
  expect(()=>adaptLegacyOperationList({})).toThrow("items");
  expect(legacyOperationListPath("reviews",{status:"approved",statuses:"approved,pending",sort:"created_at:desc",filter_kind:"story"},"opaque/+=",20)).toBe("product/reviews?limit=20&cursor=opaque%2F%2B%3D&status=approved");
  expect(legacyOperationRow("tickets",{id:"t1"})).toMatchObject({can_open_work_order:false,can_create_work_order:false});
});

test("legacy earnings only enable settlement after available_at and expose real status filters",async()=>{
  for (const available_at of [undefined,"invalid","2099-01-01T00:00:00Z"]) expect(legacyOperationActions("earnings",{status:"pending",available_at})[0].enabled).toBe(false);
  expect(legacyOperationActions("earnings",{status:"pending",available_at:"2020-01-01T00:00:00Z"})[0].enabled).toBe(true);
  expect(legacyOperationActions("earnings",{status:"cancelled",available_at:"2020-01-01T00:00:00Z"})[0].enabled).toBe(false);
  respond(()=>({items:[{id:"earning1",status:"pending",available_at:"2099-01-01T00:00:00Z",amount:"900719925474099312345"}],next_cursor:null}));
  await mount("earnings");
  expect([...host.querySelectorAll("button")].some(button=>button.textContent==="可结算")).toBe(false);expect(host.textContent).toContain("900719925474099312345");
  expect([...host.querySelectorAll("button")].find(button=>button.textContent==="确认结算")?.disabled).toBe(true);
});
