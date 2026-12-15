// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { customerSelectionColumn } from "@/live/domains/accounts/list-columns";
import { webcrypto } from "node:crypto";
import { createRoot, type Root } from "react-dom/client";
import { createRootRoute, createRouter, createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { adminTargets, defaultAdminTarget, selectAdminTarget } from "@/live/infra/target";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "isolated-old-token", profile: { role: "superadmin" } }) }));
import { AccountsPage } from "@/live/domains/accounts/accounts-page";
let host: HTMLDivElement, root: Root;
const calls: {path:string;method:string;body:unknown;key:string|null}[]=[];
const account={id:"old_1",display:{name:"旧账号"},product_status:"active",online_ms:120000,registration_source:"invitation",days:[{day:"2026-11-29",active_ms:60000}],actions:[]};
beforeEach(()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true,ResizeObserver:class{observe(){}unobserve(){}disconnect(){}},PointerEvent:MouseEvent});vi.stubGlobal("crypto",webcrypto);
 window.matchMedia=vi.fn().mockImplementation(()=>({matches:false,addEventListener(){},removeEventListener(){}}));window.scrollTo=vi.fn();HTMLElement.prototype.scrollIntoView=vi.fn();
 selectAdminTarget({...adminTargets[0],configured:true});calls.length=0;host=document.createElement("div");document.body.append(host);root=createRoot(host);
 vi.stubGlobal("fetch",vi.fn(async(url,init)=>{const call={path:String(url),method:init?.method||"GET",body:init?.body?JSON.parse(init.body):undefined,key:new Headers(init?.headers).get("Idempotency-Key")};calls.push(call);return Response.json(call.path.includes("/accounts/old_1")?account:{items:[account],next_cursor:"opaque/+="});}));
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();selectAdminTarget(defaultAdminTarget);vi.unstubAllGlobals();});
async function tick(){await act(async()=>{await new Promise(resolve=>setTimeout(resolve,20));});}
async function mount(entry="/"){const app=createRouter({routeTree:createRootRoute({validateSearch:s=>s,component:()=> <AccountsPage/>}),history:createMemoryHistory({initialEntries:[entry]})});await act(async()=>root.render(<RouterProvider router={app}/>));await tick();return app;}
async function click(text:string){const el=[...document.querySelectorAll("button")].find(b=>(b.getAttribute("aria-label") || b.textContent?.trim())===text);expect(el,text).toBeTruthy();await act(async()=>el!.click());await tick();}
test("v0 uses the shared customer list without v1 administrator, statistics, selection or unsupported commands",async()=>{
 await mount("/?account_type=admin");expect(host.textContent).toContain("旧账号");expect(host.querySelector('[aria-label="账号类型"]')).toBeNull();
 for(const text of ["创建账号","编辑","删除","内测资格","已用数据大小"])expect(host.textContent).not.toContain(text);
 expect(calls[0].path).toBe("/business-targets/v0/product/accounts?limit=10");
 await click("旧账号");expect(document.body.textContent).toContain("每日在线时长");expect(document.body.textContent).toContain("补录小红书号");
 for(const text of ["数据与用量","沙箱积分","下发 SK","待统计"])expect(document.body.textContent).not.toContain(text);
 expect(calls.every(c=>c.path.startsWith("/business-targets/v0/product/accounts"))).toBe(true);
});
test("v0 account suspension uses the old expected_status contract and original request identity",async()=>{
 await mount();const toggle=host.querySelector('[role="switch"]')!;await act(async()=>toggle.dispatchEvent(new MouseEvent("click",{bubbles:true})));await tick();
 const dialog=document.querySelector('[role="dialog"]')!;const area=dialog.querySelector("textarea")!;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area,"合成停用");area.dispatchEvent(new Event("input",{bubbles:true}));});
 await act(async()=>dialog.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));await tick();
 await act(async()=>dialog.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));await tick();
 const write=calls.find(c=>c.method==="PATCH")!;expect(write.path).toBe("/business-targets/v0/product/accounts/old_1");expect(write.body).toEqual({status:"suspended",expected_status:"active",reason:"合成停用"});expect(write.key).toBeTruthy();
});
test("v0 pagination keeps opaque cursor and never sends numbered page",async()=>{
 await mount();const next=[...host.querySelectorAll("button")].find(b=>b.textContent==="下一页")!;expect(next).toBeTruthy();await act(async()=>next.dispatchEvent(new MouseEvent("click",{bubbles:true})));await tick();expect(calls.at(-1)?.path).toContain("cursor=opaque%2F%2B%3D");expect(calls.at(-1)?.path).not.toContain("page=");
});
test("v0 shared batch selection posts only selected IDs and reason to the old batch endpoint",async()=>{
 await mount();const select=host.querySelector('[role="checkbox"][aria-label="选择 旧账号"]')!;expect(select).toBeTruthy();await act(async()=>select.dispatchEvent(new MouseEvent("click",{bubbles:true})));await tick();await click("停用选中账号（1）");const dialog=document.querySelector('[role="dialog"]')!,area=dialog.querySelector("textarea")!;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area,"合成批停");area.dispatchEvent(new Event("input",{bubbles:true}));});await act(async()=>dialog.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));await tick();
 expect(calls.some(c=>c.method==="POST")).toBe(false);expect(dialog.textContent).toContain("将停用选中的 1 个账号");expect(dialog.textContent).toContain("同一个小红书号也不能再注册");
 await act(async()=>dialog.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));await tick();
 const write=calls.find(c=>c.method==="POST")!;expect(write.path).toBe("/business-targets/v0/product/accounts/batch-suspend");expect(write.body).toEqual({ids:["old_1"],reason:"合成批停"});expect(write.key).toBeTruthy();
});

test("v0 account selection survives cursor pages and page deselection preserves other pages", async()=>{
 vi.mocked(fetch).mockImplementation(async(url, init)=>{
  const path=String(url);calls.push({path,method:init?.method||"GET",body:undefined,key:null});
  return Response.json({items:[{...account,id:path.includes("cursor=")?"old_2":"old_1",display:{name:path.includes("cursor=")?"第二页账号":"第一页账号"}}],next_cursor:path.includes("cursor=")?undefined:"next"});
 });
 const router=await mount();
 async function check(label:string){const el=host.querySelector(`[role="checkbox"][aria-label="${label}"]`)!;expect(el).toBeTruthy();await act(async()=>el.dispatchEvent(new MouseEvent("click",{bubbles:true})));await tick();}
 await check("选择 第一页账号");await click("下一页");
 expect(host.textContent).toContain("已选 1 / 200");
 await check("选择本页可停用账号");expect(host.textContent).toContain("已选 2 / 200");
 await check("选择本页可停用账号");expect(host.textContent).toContain("已选 1 / 200");
 await click("清空选择");expect(host.textContent).toContain("已选 0 / 200");
 await check("选择 第二页账号");
 await act(async()=>router.navigate({to:"/",search:{q:"changed"}}));await tick();
 expect(host.textContent).toContain("已选 0 / 200");
});
test("v0 account detail retains backfilled xiaohongshu operation value",async()=>{
 vi.mocked(fetch).mockImplementation(async url=>Response.json(String(url).includes("/accounts/old_1") ? {...account,actions:[{action:"account_xiaohongshu_backfill",details:{xiaohongshu_id:"xhs123"}}]} : {items:[account]}));
 await mount("/?record=old_1");expect(document.body.textContent).toContain("小红书号：xhs123");
});

test("v0 empty accounts never offers account creation and labels online tenant scope",async()=>{
 vi.mocked(fetch).mockImplementation(async()=>Response.json({items:[],online:3}));
 await mount();expect(host.textContent).not.toContain("创建账号");expect(host.textContent).toContain("全部可见租户近 5 分钟活跃账号 3 人");
});

test("v0 page selection enforces 200 without dropping earlier selections",()=>{
 const previous=Array.from({length:199},(_,i)=>"earlier_"+i);
 let selected=previous;
 const column=customerSelectionColumn({legacy:true,busy:false,selected,items:[{id:"new_1",product_status:"active"},{id:"new_2",product_status:"active"}],setSelected:value=>{selected=typeof value==="function"?value(selected):value;}});
 const header=column.header as ReactElement<{onChange:(ids:string[])=>void}>;
 header.props.onChange(["new_1","new_2"]);expect(selected).toEqual([...previous,"new_1"]);
 header.props.onChange([]);expect(selected).toEqual(previous);
});

test("v0 account default columns expose legacy fields with no duplicate ID or registration date",async()=>{
 await mount();
 const headers=[...host.querySelectorAll("th")].map(el=>el.textContent);
 for(const field of ["小红书号","注册来源","累计在线","注册时间"])expect(headers.filter(text=>text?.includes(field))).toHaveLength(1);
 expect(headers.some(text=>text?.includes("账号 ID"))).toBe(false);
 expect(host.textContent?.match(/old_1/g)).toHaveLength(1);
});

test("v0 explicit column preferences take precedence over full legacy defaults",async()=>{
 vi.stubGlobal("localStorage",{getItem:(key:string)=>key==="xyuno:business:table-columns:v1:accounts"?JSON.stringify(["online_ms"]):null,setItem:vi.fn(),removeItem:vi.fn()});
 await mount();const headers=[...host.querySelectorAll("th")].map(el=>el.textContent);
 expect(headers.some(text=>text?.includes("累计在线"))).toBe(false);
 expect(headers.some(text=>text?.includes("小红书号"))).toBe(true);
});
