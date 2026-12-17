// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
const state = vi.hoisted(() => ({ initial: {} as Record<string,string>, current: {} as Record<string,string> }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({token:"test",profile:{},target:{}}) }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => { const [query,set] = useState(state.initial); state.current=query; return [query,(patch:Record<string,string>)=>set(previous=>({...previous,...patch}))]; } }));
vi.mock("@/live/infra/api", async original => ({...await original<object>(),adminRequest: vi.fn(async()=>({works:[]}))}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));
import { toast } from "sonner";
import { adminRequest } from "@/live/infra/api";
import { Analytics } from "@/live/domains/analytics/dashboard";
test("收起后中文生效条件可移除，保留其他草稿，重新应用不恢复移除值", async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  state.initial={view:"push",range:"7d",kind:"story",tenant_id:"tenant",push_page:"3"};
  const host=document.createElement("div"); document.body.append(host); const root=createRoot(host);
  const button=(text:string)=>[...host.querySelectorAll("button")].find(b=>b.textContent===text)!;
  try {
    await act(async()=>root.render(<Analytics/>));
    expect(host.querySelector('[aria-label="移除筛选：作品类型：故事"]')).toBeTruthy();
    expect(host.querySelector('#analytics-filters')?.hasAttribute('hidden')).toBe(true);
    await act(async()=>button("筛选 · 2").click());
    const input=host.querySelector('input')!;
    await act(async()=>{ Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"draft-tenant"); input.dispatchEvent(new Event("input",{bubbles:true})); });
    await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="移除筛选：作品类型：故事"]')!.click());
    expect(input.value).toBe("draft-tenant");
    expect(state.current.kind).toBeUndefined(); expect(state.current.push_page).toBeUndefined();
    await act(async()=>host.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));
    expect(state.current.kind).toBe(""); expect(state.current.tenant_id).toBe("draft-tenant");
    await act(async()=>button("重置筛选").click());
    expect(state.current.range).toBe("7d"); expect(state.current.view).toBe("push");
  } finally { await act(async()=>root.unmount()); host.remove(); }
});

test("有效自定义日期整体移除恢复视图默认范围，无效日期保留校验且不显示生效日期", async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div"); document.body.append(host); const root=createRoot(host);
  try {
    state.initial={view:"works",range:"custom",from:"2026-01-01",to:"2026-01-03",push_page:"4"};
    await act(async()=>root.render(<Analytics/>));
    const remove=host.querySelector<HTMLButtonElement>('[aria-label="移除筛选：时间范围：2026-01-01 至 2026-01-03"]')!;
    expect(remove).toBeTruthy();
    await act(async()=>remove.click());
    expect(document.activeElement).toBe(host.querySelector('[aria-controls="analytics-filters"]'));
    expect(state.current.range).toBe("24h"); expect(state.current.from).toBeUndefined(); expect(state.current.to).toBeUndefined();
    expect(state.current.push_page).toBeUndefined(); expect(state.current.view).toBe("works");
    state.initial={view:"overview",range:"custom",from:"2026-01-03",to:"2026-01-01"};
    await act(async()=>root.render(<Analytics key="invalid"/>));
    expect(host.querySelector('[aria-label^="移除筛选：时间范围"]')).toBeNull();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("请选择有效的起止日期"), expect.any(Object));
  } finally { await act(async()=>root.unmount()); host.remove(); }
});

 test.each(["2026-11-31", "2026-13-01", "2025-02-29"])("非法自然日 %s 不显示生效日期、不计数且不请求", async from => {
  state.initial={view:"overview",range:"custom",from,to:"2026-12-14"};
  vi.mocked(adminRequest).mockClear();
  const host=document.createElement("div"); document.body.append(host); const root=createRoot(host);
  try {
    await act(async()=>root.render(<Analytics/>));
    expect(host.querySelector('[aria-label^="移除筛选：时间范围"]')).toBeNull();
    expect(host.querySelector('[aria-controls="analytics-filters"]')?.textContent).toBe("筛选");
    expect(adminRequest).not.toHaveBeenCalled();
  } finally { await act(async()=>root.unmount()); host.remove(); }
});
test("类型与审核枚举互不串用，旧时间链接兼容", async () => {
  state.initial={view:"works",range:"custom",from:"2026-12-01T00:00:00+08:00",to:"2026-12-03T00:00:00+08:00",kind:"approved",moderation_status:"story"};
  const host=document.createElement("div"); document.body.append(host); const root=createRoot(host);
  try {
    await act(async()=>root.render(<Analytics/>));
    expect(host.querySelector('[aria-label="移除筛选：作品类型：approved"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="移除筛选：审核状态：story"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="移除筛选：时间范围：2026-12-01 至 2026-12-03"]')).toBeTruthy();
  } finally { await act(async()=>root.unmount()); host.remove(); }
});
