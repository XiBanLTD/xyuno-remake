// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CustomerCredit } from "../live/domains/accounts/customer-credit";
import { grantMicrocredits } from "../live/domains/accounts/credit-grant-amount";
import type { Row } from "../live/infra/api";

vi.mock("@tanstack/react-router",async(importOriginal)=>({...await importOriginal<typeof import("@tanstack/react-router")>(),Link:({search,children}:{search:{record:string};children:React.ReactNode})=><a href={"/work-orders?record="+search.record}>{children}</a>}));
vi.mock("../live/auth/session",()=>({useAdmin:()=>({token:"operator-token",profile:{id:"admin-a"}})}));
const account = {id:"account",tenant_id:"tenant",display:{name:"客户甲"}};
const path="/admin/v1/product/accounts/account/credit-grants";
let host:HTMLDivElement, root:Root;
beforeEach(()=>{
  sessionStorage.clear();vi.stubGlobal("crypto",webcrypto);vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const render=()=>act(async()=>root.render(<CustomerCredit row={account}/>));
const btn=(text:string)=>[...document.querySelectorAll("button")].find(node=>node.textContent===text);
async function click(text:string){expect(btn(text),text).toBeTruthy();await act(async()=>btn(text)!.click());}
async function change(selector:"input"|"textarea",value:string){
  const field=document.querySelector(selector)!;
  const proto=selector==="input"?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;
  await act(async()=>{Object.getOwnPropertyDescriptor(proto,"value")!.set!.call(field,value);field.dispatchEvent(new Event("input",{bubbles:true}));});
}
const wallet=(balance=0,canGrant=true):Row=>({account,can_grant:canGrant,wallet:{balance,held:0,available:balance},ledger:{items:balance?[{id:"entry",kind:"credit",amount:balance,reason:"沙箱补发"}]:[]}});
const success=(id:string)=>({account_id:"account",operation_id:id,work_order_id:"order-1",work_order_state:"unconfigured",amount_microcredits:1000001,reason:"沙箱补发"});
function serve(read:()=>Response,command:(url:string,opts:RequestInit)=>Promise<Response>|Response=()=>{throw new Error("unexpected request")}) {
  vi.stubGlobal("fetch",(url:string,opts:RequestInit)=>url.includes("/billing?")?read():command(url,opts));
}
async function prepare(){
  await click("申请发放积分");await change("input","1.000001");await change("textarea"," 沙箱补发 ");await click("核对申请信息");
}
test("金额保留六位精度，拒绝舍入、非正数和越界",()=>{
  expect(grantMicrocredits("0.000001")).toBe(1);expect(grantMicrocredits("9000000000")).toBe(9000000000000000);
  for(const value of ["0","-1","1.0000001","9000000000.000001","1e2"])expect(()=>grantMicrocredits(value)).toThrow();
});
test("未绑定显示未知、已绑定零钱包显示 0，只读账号禁用发放",async()=>{
  let data:Response=Response.json({error:{code:"billing_unavailable",message:"未绑定"}},{status:409});
  serve(()=>data.clone());await render();expect(host.textContent).toContain("计费身份绑定");
  expect(btn("申请发放积分")?.disabled).toBe(true);expect([...host.querySelectorAll("dd")].map(d=>d.textContent)).toEqual(["—","—","—"]);
  data=Response.json(wallet(0,false));await click("重查钱包");
  expect([...host.querySelectorAll("dd")].map(d=>d.textContent)).toEqual(["0","0","0"]);expect(btn("申请发放积分")?.disabled).toBe(true);
});
test("未修改、改回原值和放弃关闭；提交时保护关闭，提交后显示工单链接并保留原钱包余额",async()=>{
  let release!:(r:Response)=>void,key="";
  const post=vi.fn((url:string,opts:RequestInit)=>{
    expect(url).toBe(path);expect(JSON.parse(String(opts.body))).toEqual({amount:"1.000001",reason:"沙箱补发"});
    key=(opts.headers as Record<string,string>)["Idempotency-Key"];return new Promise<Response>(r=>{release=r});
  });
  serve(()=>Response.json(wallet()),post);await render();
  await click("申请发放积分");await click("取消");
  await click("申请发放积分");await change("input","1");await click("取消");await click("继续编辑");await change("input","");await click("取消");
  await click("申请发放积分");await change("textarea","理由");await click("取消");await click("放弃修改");
  await prepare();expect(document.querySelector('[role=dialog]')?.textContent).toContain("客户甲 · account");
  await act(async()=>{const submit=btn("提交申请")!;submit.click();submit.click()});expect(post).toHaveBeenCalledTimes(1);
  expect(btn("取消")?.disabled).toBe(true);await act(async()=>release(Response.json(success(key))));
  expect(document.querySelector('[role=dialog]')).toBeNull();expect(host.textContent).toContain("已提交 1.000001 积分申请");
  expect(host.querySelector("a")?.getAttribute("href")).toContain("record=order-1");expect(host.textContent).toContain("待配置流程");expect(host.textContent).not.toContain("已到账");expect(host.textContent).toContain("暂无积分流水");expect(sessionStorage.length).toBe(0);
});
test.each([true,false])("响应丢失后重新打开，用原回执恢复；回执存在=%s",async(found)=>{
  const keys:string[]=[],bodies:string[]=[];let lookups=0;
  serve(()=>Response.json(wallet()),(url,opts)=>{
    if(opts.method==="GET"){lookups++;expect(url).toBe(path+"/"+keys[0]);return Response.json(found?{found:true,result:success(keys[0])}:{found:false});}
    keys.push((opts.headers as Record<string,string>)["Idempotency-Key"]);bodies.push(String(opts.body));
    return keys.length===1?Response.json({error:{code:"admin_result_unknown",message:"结果未确认"}},{status:504}):Response.json(success(keys[0]));
  });
  await render();await prepare();await click("提交申请");expect(btn("取消")?.disabled).toBe(true);
  await act(async()=>root.render(null));await render();
  expect(btn("申请发放积分")).toBeUndefined();await click("核实申请结果");await click("核实原请求");expect(lookups).toBe(1);
  if(!found){expect(keys.length).toBe(1);await click("按原请求重试");expect(keys[1]).toBe(keys[0]);expect(bodies[1]).toBe(bodies[0]);}
  else expect(keys.length).toBe(1);
  expect(sessionStorage.length).toBe(0);expect(host.textContent).toContain("已提交 1.000001 积分申请");
});
test("核实未见回执后重试遇撤权，仍保留原编号直至可以查证",async()=>{
  let key="",posts=0,reads=0;
  serve(()=>Response.json(wallet()),(url,opts)=>{
    if(opts.method==="GET"){expect(url).toBe(path+"/"+key);return Response.json(++reads===1?{found:false}:{found:true,result:success(key)});}
    const sent=(opts.headers as Record<string,string>)["Idempotency-Key"];
    if(!key)key=sent;
    expect(sent).toBe(key);
    return ++posts===1 ? Response.json({error:{code:"admin_result_unknown",message:"结果待确认"}},{status:504}) :
      Response.json({error:{code:"permission_denied",message:"权限不足"}},{status:403});
  });
  await render();await prepare();await click("提交申请");await click("核实原请求");await click("按原请求重试");
  expect(sessionStorage.length).toBe(1);expect(btn("取消")?.disabled).toBe(true);
  await click("核实原请求");expect(sessionStorage.length).toBe(0);expect(host.textContent).toContain("已提交 1.000001 积分申请");
});

test("升级前的直发回执恢复为历史到账结果，不再创建工单",async()=>{
  const id=crypto.randomUUID();
  sessionStorage.setItem('xyuno:business:credit-grant:'+JSON.stringify(['admin-a','tenant','account']),JSON.stringify({id,amount:'1',reason:'历史发放'}));
  const read=vi.fn((url:string,opts:RequestInit)=>{
    expect(opts.method).toBe("GET");expect(url).toBe(path+"/"+id);
    return Response.json({found:true,result:{legacy_direct:true,account_id:'account',operation_id:id,entry_id:'legacy-entry',amount_microcredits:1000000,reason:'历史发放',wallet:{balance:1000000}}});
  });
  serve(()=>Response.json(wallet()),read);await render();await click("核实申请结果");await click("核实原请求");
  expect(read).toHaveBeenCalledOnce();expect(host.textContent).toContain("历史发放已到账 1 积分");expect(host.querySelector("a")).toBeNull();
});
