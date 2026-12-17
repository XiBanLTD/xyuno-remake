// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditDashboardPage, dashboardDateRange } from "@/live/security-audit";
const state = vi.hoisted(() => ({ paths: [] as string[], exports: vi.fn(), query: {} as Record<string,string>, fail: false }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({token:"test",target:{version:"v1"},profile:{role:"admin",permissions:["product.security-audit.export"]}}) }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => { const [query,setQuery]=useState(state.query); return [query,(patch: Record<string,string>)=>setQuery({...query,...patch})]; } }));
vi.mock("@tanstack/react-router", () => ({ Link: ({children, search}: {children: React.ReactNode; search: unknown}) => <a data-search={JSON.stringify(search)}>{children}</a> }));
vi.mock("@/live/security-audit-export", () => ({ downloadAuditCsv: (...args: unknown[])=>{state.exports(...args);return Promise.resolve(1);} }));
vi.mock("@/live/security-audit-data", () => ({ useAuditDemo:()=>false, useAuditData:(path:string)=>{state.paths.push(path);return {data:{total:20,risk_count:2,risk_categories:[{id:"violence",name:"暴力",count:1,by_risk:{R3:1,high:1}}],categorized_risk_count:1,multi_category_count:0,uncategorized_risk_count:1,dimensions:[],trend:[],top_labels:[],stages:[]},loading:false,refresh:vi.fn()};} }));
vi.mock("@/live/infra/resource", () => ({ useResourceRead:(path:string)=>{if(path)state.paths.push(path);return {data:path.includes("/dashboard/records?") ? {total:30,items:[{id:"record-1",risk_level:"future",review_state:"future",audit_source:"realtime"}]}:undefined,loading:false,error:state.fail?"明细读取失败":"",refresh:vi.fn()};} }));
vi.mock("recharts", () => ({ ResponsiveContainer:()=>null,AreaChart:()=>null,Area:()=>null,CartesianGrid:()=>null,XAxis:()=>null,Tooltip:()=>null }));
let host:HTMLDivElement, root:Root;
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});state.paths=[];state.query={};state.fail=false;state.exports.mockClear();vi.stubGlobal("matchMedia",vi.fn(()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()})));host=document.createElement("div");document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const render=()=>act(async()=>root.render(<AuditDashboardPage/>));
const click=async(text:string)=>{const button=Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b=>(b.textContent?.includes(text) || b.getAttribute("aria-label")?.includes(text)));expect(button).toBeTruthy();await act(async()=>button!.click());};
const detail=()=>state.paths.filter(p=>p.includes("/dashboard/records?")).at(-1)!;
test("首屏仅汇总，指标点击展开服务端明细，分页与分类重置沿用导出条件",async()=>{
 await render();expect(state.paths.every(p=>!p.includes("/records"))).toBe(true);
 await click("检出风险");expect(new URLSearchParams(detail().split("?")[1]).get("metric")).toBe("risk");
 expect(host.textContent).toContain("风险未确认");expect(host.textContent).toContain("状态未确认");
 await click("下一页");expect(new URLSearchParams(detail().split("?")[1]).get("page")).toBe("2");
 await chooseSelect(host.querySelector('[role="combobox"][aria-label="检测分类"]')!,"contentModeration");
 const params=new URLSearchParams(detail().split("?")[1]);expect(params.get("page")).toBe("1");expect(params.get("dimension")).toBe("contentModeration");
 await click("导出 CSV");expect(state.exports.mock.calls[0][1]).toBe("/dashboard/records/export?"+params);
});
test("处置记录携带记录身份和独立看板租户，丢弃外来返回地址",async()=>{
 state.query={metric:"total",tenant_id:"tenant-A",audit_page:"2",return_to:"https://evil.example",unrelated:"secret"};await render();
 const link=Array.from(host.querySelectorAll('a[data-search]')).find(a=>a.textContent?.includes('查看记录与处置'))!;const search=JSON.parse(link.getAttribute("data-search")!);
 expect(search.record_id).toBe("record-1");expect(search.dashboard_tenant_id).toBe("tenant-A");expect(search.tenant_id).toBeUndefined();expect(search.return_to).toBeUndefined();expect(search.unrelated).toBeUndefined();expect(search.audit_page).toBe("2");
});
test("读取异常禁止导出",async()=>{state.query={metric:"total"};state.fail=true;await render();const button=Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b=>b.textContent==="导出 CSV")!;expect(button.disabled).toBe(true);await act(async()=>button.click());expect(state.exports).not.toHaveBeenCalled();});
test("日期拒绝无效日期、未来和超过90天范围",()=>{expect(dashboardDateRange({start_date:"2026-02-30",end_date:"2099-01-01"},"2026-12-01")).toEqual({start:"2026-11-02",end:"2026-12-01"});expect(dashboardDateRange({start_date:"2026-01-01",end_date:"2026-12-01"},"2026-12-01").start).toBe("2026-11-02");});
test("作品来源与场景双向联动，风险不可下钻，退出作品恢复全部范围",async()=>{
 await render();
 await chooseSelect(host.querySelector('[role="combobox"][aria-label="检测分类"]')!,"contentModeration");
 await chooseSelect(host.querySelector('[role="combobox"][aria-label="检测来源"]')!,"card");
 let params=new URLSearchParams(state.paths.filter(path=>path.startsWith("/dashboard?")).at(-1)!.split('?')[1]);
 expect(params.get('scenario')).toBe('card');expect(params.get('dimension')).toBe('all');
 const risk=host.querySelector<HTMLButtonElement>('[aria-label="查看检出风险明细"]')!;expect(risk.disabled).toBe(true);
 await click('查看总检测明细');expect(new URLSearchParams(detail().split('?')[1]).get('start_date')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
 await chooseSelect(host.querySelector('[role="combobox"][aria-label="审核场景"]')!,"all");
 params=new URLSearchParams(state.paths.filter(path=>path.startsWith("/dashboard?")).at(-1)!.split('?')[1]);expect(params.get('audit_source')).toBe('all');expect(params.get('scenario')).toBe('all');expect(host.querySelector('[aria-label="检测明细"]')).toBeNull();
 await chooseSelect(host.querySelector('[role="combobox"][aria-label="审核场景"]')!,"card");params=new URLSearchParams(state.paths.filter(path=>path.startsWith("/dashboard?")).at(-1)!.split('?')[1]);expect(params.get('audit_source')).toBe('card');
});
test("作品旧risk参数不发起风险明细",async()=>{state.query={audit_source:'card',metric:'risk',dimension:'sensitiveData'};await render();expect(state.paths.some(path=>path.includes('/records?'))).toBe(false);expect(new URLSearchParams(state.paths.filter(path=>path.startsWith("/dashboard?")).at(-1)!.split('?')[1]).get('dimension')).toBe('all');});

