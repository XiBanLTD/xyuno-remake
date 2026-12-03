import './ui-controls'
// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CustomerSk } from "../live/domains/accounts/customer-sk";
import { type Row } from "../live/infra/api";

vi.mock("../live/auth/session",()=>({useAdmin:()=>({token:"admin-test-token",profile:{id:"operator-a"}})}));
let host:HTMLDivElement,root:Root;
beforeEach(()=>{
  sessionStorage.clear();
  vi.stubGlobal("crypto",webcrypto);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals()});
const row={id:"account-a",tenant_id:"tenant",display:{name:"账号 A"},product_status:"active"};
const applications=[{id:"app-1",name:"应用一"},{id:"app-2",name:"应用二"}];
const state=(bound=false):Row=>({account_id:row.id,tenant_id:row.tenant_id,applications,app_id:bound?"app-1":null,state:bound?"bound":"unbound",
  key_id:bound?"never-show-complete-key-123456":null,can_issue:!bound,can_reset:bound,pending:null});
let stats:Row;
beforeEach(()=>{stats={model:{input_tokens:null,output_tokens:null,total_tokens:null,complete_count:"0",request_count:"3",coverage_pct:"0.00"},
  window:{date_from:"2026-11-17",date_to:"2026-11-23"}}});
function serve(read:()=>Row,write:(body:Row,id:string)=>Response|Promise<Response>) {
  vi.stubGlobal("fetch",async (url:string,o:RequestInit)=>{
    if (url.endsWith("/data-statistics")) return Response.json(stats);
    expect(url).toBe("/admin/v1/product/accounts/account-a/sk");
    if(o.method==="POST")return write(JSON.parse(String(o.body)),(o.headers as Record<string,string>)["Idempotency-Key"]);
    return Response.json(read());
  });
}
const render=()=>act(async()=>root.render(<CustomerSk row={row}/>));
const button=(s:string)=>[...document.querySelectorAll("button")].find(n=>n.textContent?.trim()===s);
async function click(s:string){expect(button(s),s).toBeTruthy();await act(async()=>button(s)!.click())}
const select=()=>document.querySelector('[data-slot="select-native"]') as HTMLSelectElement;
async function choose(s:string){await act(async()=>{select().value=s;select().dispatchEvent(new Event("change",{bubbles:true}))})}

test("下发既有账号：未修改关闭、恢复表单、只提交选定应用，完成后清除密钥",async()=>{
  let bound=false;
  const write=vi.fn((body:Row,id:string)=>{expect(body).toEqual({action:"issue",app_id:"app-2"});expect(id).toMatch(/^[0-9a-f-]{36}$/);bound=true;
    return Response.json({...row,account_id:row.id,issued_sk:"key-for-delivery"})});
  serve(()=>state(bound),write);
  await render();
  expect(host.textContent).toContain("2026-11-17 至 2026-11-23");
  expect([...host.querySelectorAll("dd")].map(d=>d.textContent)).toEqual(["—","—","—"]);
  await click("下发 SK");await click("取消");expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click("下发 SK");await choose("app-2");await click("取消");await click("继续编辑");expect(select().value).toBe("app-2");
  await choose("");await click("取消");expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await click("下发 SK");await choose("app-1");await click("取消");await click("放弃修改");
  await click("下发 SK");expect(select().value).toBe("");await choose("app-2");await click("确认下发 SK");
  expect(write).toHaveBeenCalledTimes(1);expect(document.querySelector<HTMLInputElement>("input[readonly]")?.value).toBe("key-for-delivery");
  await click("完成");expect(document.querySelector("input[readonly]")).toBeNull();expect(button("重置 SK")).toBeTruthy();
  expect(host.textContent).not.toContain("never-show-complete-key");
});
test("重置响应丢失后锁定关闭并复用同一编号；当平台确认请求过时，允许关闭",async()=>{
  const keys:string[]=[];let resolveFirst!:(r:Response)=>void;
  serve(()=>state(true),(body,id)=>{expect(body).toEqual({action:"reset"});keys.push(id);return keys.length===1?new Promise(r=>{resolveFirst=r}):
    Response.json({error:{code:"sk_operation_superseded",message:"该请求已过时"}},{status:409})});
  await render();await click("重置 SK");await click("确认重置 SK");expect(button("取消")?.disabled).toBe(true);
  await act(async()=>resolveFirst(Response.json({error:{code:"sk_operation_pending",message:"结果待确认"}},{status:503})));
  expect(button("取消")?.disabled).toBe(true);await click("核实原请求");expect(keys.length).toBe(2);expect(keys[0]).toBe(keys[1]);
  expect(button("取消")?.disabled).toBe(false);await click("取消");expect(document.querySelector('[role="dialog"]')).toBeNull();
});
test("重新打开待处理账号后，以服务端返回的原编号核实，不生成另一次签发",async()=>{
  const original=webcrypto.randomUUID(),write=vi.fn((body:Row,id:string)=>{expect(id).toBe(original);expect(body).toEqual({action:"issue",app_id:"app-2"});
    return Response.json({account_id:row.id,tenant_id:row.tenant_id,issued_sk:"key-for-original-operation"})});
  serve(()=>({...state(),can_issue:false,pending:{action:"issue",app_id:"app-2",operation_id:original}}),write);
  await render();expect(button("下发 SK")).toBeUndefined();await click("核实签发结果");expect(select().disabled).toBe(true);
  await click("核实原请求");expect(write).toHaveBeenCalledOnce();await click("完成");
});


test("响应丢失后重开已绑定账号，即使平台已完成也沿用原编号取回结果",async()=>{
  const keys:string[]=[];let bound=false;
  serve(()=>state(bound),(_body,id)=>{keys.push(id);bound=true;return keys.length===1?
    Response.json({error:{code:"admin_result_unknown",message:"结果未知"}},{status:504}):
    Response.json({account_id:row.id,tenant_id:row.tenant_id,issued_sk:"private-result-after-reload"})});
  await render();await click("下发 SK");await choose("app-2");await click("确认下发 SK");
  expect(button("取消")?.disabled).toBe(true);
  await act(async()=>root.render(null));await render();
  expect(button("重置 SK")).toBeUndefined();
  await click("核实签发结果");await click("核实原请求");
  expect(keys.length).toBe(2);expect(keys[1]).toBe(keys[0]);expect(sessionStorage.length).toBe(0);
  await click("完成");expect(button("重置 SK")).toBeTruthy();
});

test("未配置客户密钥查询明确不可用且保留业务上游编号，不把未知绑定显示未绑定",async()=>{
 const fetch=vi.fn(async(url:string)=>url.endsWith('/data-statistics')?Response.json(stats):Response.json({error:{code:'sk_service_unavailable',message:'尚未配置客户密钥管理服务。'}},{status:503}));vi.stubGlobal('fetch',fetch);
 await act(async()=>root.render(<CustomerSk row={{...row,upstream_user_id:'recorded-upstream-user'}}/>));
 expect(host.textContent).toContain('当前本地未接入客户密钥查询，绑定状态未核实');expect(host.textContent).toContain('recorded-upstream-user');expect(host.textContent).not.toContain('尚未绑定 SK');expect(button('下发 SK')).toBeUndefined();expect(button('重置 SK')).toBeUndefined();expect(button('核实签发结果')).toBeUndefined();expect(fetch).toHaveBeenCalledTimes(2);
});
