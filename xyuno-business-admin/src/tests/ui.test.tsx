// @vitest-environment jsdom
import { chooseSelect, checked } from "./ui-controls";
import { webcrypto } from "node:crypto";
import type { Action } from "sonner";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { GuardedDialog } from "@/components/shared/dialog";
import { BindPhone } from "@/live/auth/bind-phone";
import { AdminSession } from "@/live/auth/session";
import * as adminAuth from "@/live/auth/admin-auth";
import { ThemeProvider } from "@/context/theme-provider";
import { DirectionProvider } from "@/context/direction-provider";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { router, preloadPages } from "@/app/router";
import { getModule } from "@/app/navigation";
// Module pages are lazy; load them once so page switches render within the usual tick.
beforeAll(() => preloadPages(), 60000);
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(adminAuth, "restoreSession").mockResolvedValue(undefined);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
    clear: () => storage.clear(),
  });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    PointerEvent: MouseEvent,
  });
  window.matchMedia = vi
    .fn()
    .mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  window.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.mocked(adminAuth.restoreSession).mockRestore();
  vi.unstubAllGlobals();
});
const click = async (label: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  expect(button, `button ${label}`).toBeTruthy();
  await act(async () => button!.click());
};
const tick = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
};
async function setLoginInput(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submitLogin(username: string, password: string) {
  const form = host.querySelector("form")!;
  form.querySelector<HTMLInputElement>('[name="username"]')!.value = username;
  form.querySelector<HTMLInputElement>('[name="secret"]')!.value = password;
  await setLoginInput(form.querySelector<HTMLInputElement>("#login-slide")!, "100");
  return act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}
test("必填错误在字段下显示中文提示，并聚焦当前登录方式的首个错误", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminSession>运营首页</AdminSession>));
  await submitLogin("   ", "");
  const username = host.querySelector<HTMLInputElement>('[name="username"]')!;
  expect(document.activeElement).toBe(username);
  expect(username.getAttribute("aria-invalid")).toBe("true");
  expect(host.querySelector("#username-error")?.textContent).toBe("请输入用户名或手机号");
  expect(host.querySelector("#secret-error")?.textContent).toBe("请输入密码");
  await click("Token 登录");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  const token = host.querySelector<HTMLInputElement>('[name="secret"]')!;
  token.value = "   ";
  await click("登录");
  expect(document.activeElement).toBe(token);
  expect(token.getAttribute("aria-describedby")).toBe("secret-error");
  expect(host.querySelector("#secret-error")?.textContent).toBe("请输入管理 Token");
  expect(fetcher).not.toHaveBeenCalled();
});
test("密码登录须滑到终点，凭据变更、切换方式或登录失败会重置确认", async () => {
  const fetcher = vi.fn(async () => Response.json({ error: { message: "凭据无效" } }, { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminSession>运营首页</AdminSession>));
  const slider = () => host.querySelector<HTMLInputElement>("#login-slide")!;
  const login = () => host.querySelector<HTMLButtonElement>('button[aria-live="polite"]')!;
  const submit = () => act(async () => { host.querySelector("form")!.requestSubmit(); });
  await setLoginInput(host.querySelector("#login-username")!, "alice");
  await setLoginInput(host.querySelector("#login-secret")!, "password");
  // An unfinished drag released anywhere eases back to the start frame by frame.
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const now = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(now);
  await act(async () => { slider().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
  await setLoginInput(slider(), "70");
  await act(async () => { window.dispatchEvent(new MouseEvent("pointerup")); });
  await act(async () => { frames.shift()!(now + 100); });
  const midway = Number(slider().value);
  expect(midway).toBeGreaterThan(0);
  expect(midway).toBeLessThan(70);
  expect(host.querySelector(".login-confirm")!.getAttribute("data-returning")).toBe("true");
  await act(async () => { frames.shift()!(now + 1000); });
  expect(slider().value).toBe("0");
  expect(frames).toHaveLength(0);
  expect(host.querySelector(".login-confirm")!.getAttribute("data-returning")).toBe("false");
  expect(login().disabled).toBe(true);
  await submit();
  expect(fetcher).not.toHaveBeenCalled();
  await setLoginInput(slider(), "100");
  expect(login().disabled).toBe(false);
  await setLoginInput(host.querySelector("#login-secret")!, "edited");
  expect(login().disabled).toBe(true);
  await setLoginInput(slider(), "100");
  await click("Token 登录");
  expect(slider()).toBeNull();
  expect(login().disabled).toBe(false);
  await click("密码登录");
  expect(slider().value).toBe("0");
  await submitLogin("alice", "edited");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(slider().value).toBe("0");
  await submit();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
test("密码框内切换明文保留输入，切换登录方式后重新遮蔽", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminSession>运营首页</AdminSession>));
  const password = host.querySelector<HTMLInputElement>("#login-secret")!;
  password.value = "entered password";
  const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="显示密码"]')!;
  expect(password.type).toBe("password");
  await act(async () => toggle.click());
  expect(password.type).toBe("text");
  expect(password.value).toBe("entered password");
  expect(toggle.getAttribute("aria-label")).toBe("隐藏密码");
  await act(async () => toggle.click());
  expect(password.type).toBe("password");
  await act(async () => toggle.click());
  await click("Token 登录");
  const token = host.querySelector<HTMLInputElement>("#login-secret")!;
  expect(token.type).toBe("password");
  expect(token.value).toBe("");
  expect(host.querySelector('button[aria-label="显示管理 Token"]')).toBeTruthy();
  expect(fetcher).not.toHaveBeenCalled();
});
test("未开放短信时展示表单并禁止发码和登录，切换后清除凭据", async () => {
  const fetcher = vi.fn(async () => Response.json({methods: {sms: false}}));
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminSession>运营首页</AdminSession>));
  const methods = host.querySelector('[aria-label="登录方式"]')!;
  expect([...methods.querySelectorAll("button")].map(button => button.textContent)).toEqual(["密码登录", "手机号验证码", "Token 登录"]);
  expect(host.textContent).not.toContain("账号登录");
  host.querySelector<HTMLInputElement>('[name="secret"]')!.value = "previous";
  await click("手机号验证码");
  expect(host.querySelector("#sms-status")?.textContent).toBe("手机号验证码登录暂未开放");
  expect(host.querySelector("#login-phone")).toBeTruthy();
  expect(host.querySelector("#login-code")).toBeTruthy();
  for (const label of ["获取验证码", "登录"]) {
    expect([...host.querySelectorAll("button")].find(b => b.textContent === label)?.disabled).toBe(true);
    await click(label);
  }
  await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", {bubbles: true, cancelable: true})); });
  await click("Token 登录");
  await click("密码登录");
  expect(host.querySelector<HTMLInputElement>('[name="secret"]')?.value).toBe("");
  expect(fetcher.mock.calls.map(call => (call as unknown[])[0])).toEqual(["/api/v1/admin-auth/config"]);
});
test("刷新清理旧管理口令，密码原样兑换后校验运营权限", async () => {
  const key = "xinyuzhou:operations-admin-session:v1";
  localStorage.setItem(key, "saved-token");
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/login/password")) {
      expect(JSON.parse(String(init.body))).toEqual({username: "alice", password: " space "});
      return Response.json({session_token: "ams-example", expires_at: new Date(Date.now() + 60000).toISOString()});
    }
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer ams-example");
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminSession>运营首页</AdminSession>));
  expect(localStorage.getItem(key)).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  await submitLogin("alice", " space ");
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/admin-auth/login/password", "/api/v1/admin-auth/me", "/api/v1/product/overview"]);
  expect(host.textContent).toBe("运营首页");
  expect(localStorage.getItem(key)).toBeNull();
});
test("刷新恢复会话使用稳定状态页，完整校验前不显示登录背景或受保护页面", async () => {
  let restored!: (session: {token:string;expires:number}) => void;
  let admitted!: (response:Response) => void;
  vi.mocked(adminAuth.restoreSession).mockImplementation(() => new Promise(resolve => { restored=resolve; }));
  const fetcher=vi.fn(async (url:string) => url.endsWith("/overview")
    ? new Promise<Response>(resolve => { admitted=resolve; }) : Response.json({}));
  vi.stubGlobal("fetch",fetcher);
  const onAuthenticated=vi.fn();
  await act(async () => root.render(<AdminSession onAuthenticated={onAuthenticated}>受保护运营页</AdminSession>));
  expect(host.querySelector('[aria-label="恢复管理会话"]')).toBeTruthy();
  expect(host.querySelector(".login-scene")).toBeNull();
  expect(host.textContent).not.toContain("正在登录");
  expect(host.textContent).not.toContain("受保护运营页");
  await act(async () => { await new Promise(resolve=>setTimeout(resolve,270)); });
  expect(host.querySelector('.session-recovery-anchor[data-busy="true"]')).toBeTruthy();
  expect(host.querySelector<HTMLButtonElement>('.session-recovery-actions button')!.disabled).toBe(true);
  expect(host.textContent).toContain("正在恢复管理会话");
  await act(async () => restored({token:"ams-restored",expires:Date.now()+60_000}));
  expect(fetcher.mock.calls.map(([url])=>url)).toEqual(["/api/v1/admin-auth/me","/api/v1/product/overview"]);
  expect(host.querySelector(".login-scene")).toBeNull();
  expect(host.textContent).not.toContain("正在登录");
  expect(host.textContent).not.toContain("受保护运营页");
  await act(async () => admitted(Response.json({})));
  expect(host.textContent).toBe("受保护运营页");
  expect(onAuthenticated).not.toHaveBeenCalled();
});
test("恢复时运营权限被拒绝仍锁定页面，并在应用加载界面保留重试和退出", async () => {
  vi.mocked(adminAuth.restoreSession).mockResolvedValue({token:"ams-restored",expires:Date.now()+60_000});
  let attempts=0;
  vi.stubGlobal("fetch",vi.fn(async (url:string)=> url.endsWith("/overview") && ++attempts===1
    ? Response.json({}, {status:403}) : Response.json({})));
  await act(async () => root.render(<AdminSession>受保护运营页</AdminSession>));
  expect(host.querySelector(".login-scene")).toBeNull();
  expect(host.textContent).toContain("运营权限待确认");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("重新验证运营权限");
  expect(host.textContent).toContain("退出并切换账号");
  expect(host.textContent).not.toContain("受保护运营页");
  await click("重新验证运营权限");
  expect(host.textContent).toBe("受保护运营页");
});
test("代理临时不可用显示连接状态页，手动重试期间保持布局与锁定且不重复登录", async () => {
  vi.mocked(adminAuth.restoreSession).mockResolvedValue({token:"ams-restored",expires:Date.now()+60_000});
  let finish!: (response: Response) => void;
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(new Response("proxy unavailable", { status: 500 }))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminSession>受保护运营页</AdminSession>));
  expect(host.querySelector("h1")?.textContent).toBe("暂时无法连接管理服务");
  expect(host.textContent).not.toContain("HTTP 500");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("验证通过后将返回当前页面");
  expect(host.textContent).not.toContain("重新验证运营权限");
  expect(host.textContent).not.toContain("受保护运营页");
  expect(host.querySelector(".login-scene")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
  await click("重试连接");
  expect(host.textContent).not.toContain("受保护运营页");
  expect(host.textContent).toContain("正在验证会话");
  expect(host.querySelectorAll(".session-recovery-actions button")).toHaveLength(2);
  expect([...host.querySelectorAll<HTMLButtonElement>(".session-recovery-actions button")].every(button => button.disabled)).toBe(true);
  await act(async () => finish(Response.json({})));
  expect(host.textContent).toBe("受保护运营页");
  expect(adminAuth.restoreSession).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
});
test("恢复失败支持原有核实操作，无会话或会话失效仍回正常登录界面", async () => {
  const { toast } = await import("sonner");
  const notification = vi.spyOn(toast, "error");
  vi.mocked(adminAuth.restoreSession).mockRejectedValueOnce(new Error("恢复服务不可用"))
    .mockResolvedValue({token:"ams-expired",expires:Date.now()+60_000});
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({}, {status:401})));
  await act(async () => root.render(<AdminSession>受保护运营页</AdminSession>));
  expect(host.querySelector(".login-scene")).toBeNull();
  expect(host.textContent).not.toContain("恢复服务不可用");
  expect(host.textContent).toContain("管理会话等待恢复");
  expect(notification).toHaveBeenCalledWith("连接尚未恢复，可稍后重试。", { id: "business-session-recovery" });
  await click("核实当前会话");
  expect(host.querySelector(".login-scene")).toBeTruthy();
  expect(host.querySelector('[name="secret"]')).toBeTruthy();
  expect(notification).toHaveBeenCalledWith("会话已失效，请重新登录。", { id: "business-login-error" });
  notification.mockRestore();
  expect(host.textContent).not.toContain("受保护运营页");
});
test("每次恢复重试失败都使用一条短通知，正文不显示服务原始错误", async () => {
  const { toast } = await import("sonner");
  const notification = vi.spyOn(toast, "error");
  vi.mocked(adminAuth.restoreSession).mockRejectedValue(new Error("服务暂时无法处理请求，请稍后重试。"));
  await act(async () => root.render(<AdminSession>受保护运营页</AdminSession>));
  expect(notification).toHaveBeenCalledTimes(1);
  for (let attempt = 0; attempt < 2; attempt++) {
    await click("核实当前会话");
    expect(notification).toHaveBeenCalledTimes(attempt + 2);
    expect(host.textContent).not.toContain("服务暂时无法处理请求");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelectorAll(".session-recovery-actions button")).toHaveLength(1);
  }
  expect(notification).toHaveBeenLastCalledWith("连接尚未恢复，可稍后重试。", { id: "business-session-recovery" });
  notification.mockRestore();
});
test("Token 登录遇到 403 保留退出入口，退出结果未知时支持重试", async () => {
  const { toast } = await import("sonner");
  const notification = vi.spyOn(toast, "error");
  let logouts = 0;
  let finishCheck!: (response: Response) => void;
  const check = new Promise<Response>(resolve => { finishCheck = resolve; });
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/login/token")) {
      expect(JSON.parse(String(init.body))).toEqual({token:"long-token"});
      return Response.json({session_token:"ams-token-test", expires_at:new Date(Date.now()+60000).toISOString()});
    }
    if (url.endsWith("/overview")) return check;
    if (url.endsWith("/logout") && ++logouts === 1) throw new TypeError("network");
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminSession>运营首页</AdminSession>));
  host.querySelector<HTMLInputElement>('[name="secret"]')!.value = "draft-password";
  await click("Token 登录");
  const input = host.querySelector<HTMLInputElement>('[name="secret"]')!;
  expect(input.value).toBe("");
  input.value = "long-token";
  await click("登录");
  expect(host.querySelector('button[aria-live="polite"]')?.textContent).toBe("正在登录…");
  expect(host.textContent).not.toContain("重新验证运营权限");
  expect(host.textContent).not.toContain("退出并切换账号");
  expect(host.textContent).not.toContain("运营首页");
  await act(async () => finishCheck(Response.json({error:{message:"无权访问"}}, {status:403})));
  expect(host.textContent).not.toContain("403 · 此账号没有运营管理权限。");
  expect(notification).toHaveBeenCalledWith("请确认当前账号的运营权限。", { id: "business-session-recovery" });
  expect(host.textContent).toContain("重新验证运营权限");
  expect(host.textContent).not.toContain("运营首页");
  await click("退出并切换账号");
  await vi.waitFor(() => expect(notification).toHaveBeenCalledWith("退出结果尚未确认，请重试退出。", { id: "business-session-recovery" }));
  expect(host.textContent).not.toContain("重新验证运营权限");
  await click("退出并切换账号");
  // 退出前的指纹由 crypto.subtle.digest 在线程池计算，act 不会等待，负载下须轮询回到登录页。
  await vi.waitFor(() => expect(host.querySelector<HTMLInputElement>('[name="secret"]')?.value).toBe(""), { timeout: 5000 });
  expect(logouts).toBe(2);
  notification.mockRestore();
});
function Harness({ busy = false }: { busy?: boolean }) {
  const [open, setOpen] = useState(true);
  const [value, setValue] = useState("初始值");
  return open ? (
    <GuardedDialog
      title="编辑测试"
      dirty={value !== "初始值"}
      busy={busy}
      onClose={() => setOpen(false)}
    >
      <p>{value}</p>
      <button onClick={() => setValue("修改值")}>修改</button>
      <button onClick={() => setValue("初始值")}>还原</button>
    </GuardedDialog>
  ) : (
    <button
      onClick={() => {
        setValue("初始值");
        setOpen(true);
      }}
    >
      重新打开
    </button>
  );
}
test("unchanged closes; dirty continue retains data; discard resets on reopening; restoring original needs no confirmation", async () => {
  await act(async () => root.render(<Harness />));
  await click("取消");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await click("重新打开");
  await click("修改");
  await click("取消");
  expect(document.querySelector("[role=alertdialog]")?.textContent).toContain(
    "有未保存的修改，关闭后将放弃这些修改。",
  );
  await click("继续编辑");
  expect(document.querySelector("[role=dialog]")?.textContent).toContain(
    "修改值",
  );
  await click("取消");
  await click("放弃修改");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await click("重新打开");
  expect(document.querySelector("[role=dialog]")?.textContent).toContain(
    "初始值",
  );
  await click("修改");
  await click("还原");
  await click("取消");
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(document.querySelector("[role=dialog]")).toBeNull();
});
test("Escape and outside pointer share close guard; submitting blocks all closing", async () => {
  await act(async () => root.render(<Harness />));
  await tick();
  await click("修改");
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(document.querySelector("[role=alertdialog]")).toBeTruthy();
  await click("继续编辑");
  await act(async () => {
    document
      .querySelector("[data-slot=dialog-overlay]")!
      .dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
  });
  expect(document.querySelector("[role=alertdialog]")).toBeTruthy();
  await click("继续编辑");
  await act(async () => root.render(<Harness busy />));
  await click("取消");
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  const close = document.querySelector<HTMLButtonElement>(
    "[data-slot=dialog-close]",
  )!;
  await act(async () => close.click());
  expect(document.querySelector("[role=dialog]")).toBeTruthy();
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
});
test("core live routes render and account page navigation queries the server", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith("/login/password")) return Response.json({
        session_token: "ams-ui", expires_at: new Date(Date.now() + 60000).toISOString(),
      });
      if (url.endsWith("work-orders/order-from-old-page")) return Response.json({
        id: "order-from-old-page", source: "report", domain: "report", case_id: "report-a", attempt_id: "1",
        actor_id: "reviewer", assignee: "reviewer", state: "assigned", version: 1, config: { name: "举报审批", reviewers: ["reviewer"], actions: ["hide"] },
        evidence: {reason: "举报材料快照", target_type: "post", target_id: "p"}, history: [],
      });
      if (url.includes("creators?") || url.includes("reviews?")) return Response.json({items: [
        {id:"submission-1",status:"pending", work_order_id:"review-attempt-2"},
        {id:"submission-old",status:"approved", work_order_id:null},
      ]});
      if (url.includes("reports?")) return Response.json({items: [{id:"report-a",status:"open", work_order_id:"order-from-old-page"}]});
      if (url.endsWith("/product/prices"))
        return Response.json({routes:[{model:"deepseek-on-bailian",channel:"qwen",enabled:true},{model:"pilot-pro",channel:"deepseek",enabled:false}],
          items:[{model:"deepseek-on-bailian",mode:"tokens",input_price:"123456",output_price:"800000",max_charge:"5000000",enabled:true,revision:2}]});
      if (url.includes("product/billing?account_id=")) {
        const extra = url.includes("cursor=");
        return Response.json({account:{id:"wallet-a"},wallet:{available:"2400000",held:"100000",balance:"2500000"},
          executions:{items:[{id:extra?"second-call":"first-call",request_id:extra?"second-call":"first-call",usage_id:"19",channel:"lingxin",model:"custom",status:"settled"}],next_cursor:extra?null:"first-call"},
          ledger:{items:[{id:extra?3:4,kind:"adjust",reason:extra?"earlier entry":"opening entry"}],next_cursor:extra?null:"4"}});
      }
      if (url.includes("model-usage?"))
        return Response.json({items:[
          {id:"19",request_id:"request-pilot",tenant_id:"tenant-a",user_id:"alice",model:"qwen",mode:"per_success",channel:"unknown",charged:"32",status:"settled"},
          {id:"20",request_id:"request-free",tenant_id:"tenant-b",user_id:"bob",model:"qwen",mode:"free",channel:"qwen",charged:"0",status:"settled",usage:{prompt_tokens:1250,completion_tokens:0}},
        ]});
      if (url.includes("billing/request?"))
        return Response.json({request_id:"request-pilot",channel:"unknown",price:{mode:"per_success",unit_price:"32",max_charge:"100"},status:"settled",reserved:"100",charged:"32",released:"68",ledger:[{kind:"settle",amount:"-32",held_change:"-100"}]});
      return Response.json(
        url.includes("accounts?")
          ? {
              items: [
                {
                  id: "account-real",
                  display: { name: "真实接口账号" },
                  product_status: "active",
                },
              ],
              next_cursor: url.includes("page=2") ? null : "opaque-cursor",
              total: 11,
              online: 1,
            }
          : { items: [] },
      );
    }),
  );

  router.update({
    history: createMemoryHistory({ initialEntries: ["/accounts"] }),
  });
  await act(async () =>
    root.render(
      <ThemeProvider defaultTheme="dark">
        <DirectionProvider>
          <AdminSession>
            <RouterProvider router={router} />
          </AdminSession>
        </DirectionProvider>
      </ThemeProvider>,
    ),
  );
  await tick();
  await submitLogin("ui", "example");
  await tick();
  const footerToggle = host.querySelector<HTMLButtonElement>('[data-sidebar="footer"] button[aria-expanded]')!;
  await act(async () => footerToggle.click());
  expect(footerToggle.getAttribute("aria-label")).toBe("展开侧边栏");
  await act(async () => footerToggle.click());
  expect(footerToggle.getAttribute("aria-label")).toBe("折叠侧边栏");
  // Keep this scenario's existing route scope; labels come from the current menu.
  // Feature-specific suites cover newer routes with their own API fixtures.
  const routes = ["overview", "dashboard", "reviews", "publications", "creators", "reports",
    "accounts", "tickets", "catalog", "activities", "participations", "earnings", "withdrawals",
    "prices", "billing", "invite-policy", "registration-invites", "cdk"];
  for (const id of routes) {
    const module = getModule(id === "prices" ? "system-models" : id)!;
    await act(async () => {
      await router.navigate({
        to: "/$module",
        params: { module: id },
        search: {},
      });
    });
    await tick();
    const breadcrumb = host.querySelector('nav[aria-label="面包屑导航"]')!;
    expect(breadcrumb.querySelector("a")?.getAttribute("href")).toBe("/");
    expect(breadcrumb.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe(`/${module.id}`);
    expect(breadcrumb.querySelector('[aria-current="page"]')?.textContent).toBe(module.title);
    expect(host.querySelector("main h1")).toBeNull();
    if (["creators", "reviews"].includes(module.id)) {
      const links = [...host.querySelectorAll<HTMLAnchorElement>("tbody a")].filter(a => a.textContent === "处理审核工单");
      expect(links).toHaveLength(1);
      const target = new URL(links[0].href);
      expect(target.pathname).toBe("/work-orders");
      expect(target.searchParams.get("record")).toBe("review-attempt-2");
      expect(target.searchParams.get("source")).toBe(module.id === "reviews" ? "publication" : "creator");
      expect(host.querySelector("tbody")?.textContent).toContain(module.id === "reviews" ? "查看快照" : "查看详情");
    }
    expect(document.body.textContent).toContain("芯宇宙");
    expect(document.body.textContent).not.toContain("\u5fc3宇宙");
  }
  await act(async () => { await router.navigate({to:"/$module",params:{module:"workflows"},search:{}}); });
  await tick(); expect(host.querySelector('nav [aria-current="page"]')?.textContent).toBe("流程配置");
  await act(async () => { await router.navigate({to:"/$module",params:{module:"reports"},search:{}}); });
  await tick();
  const link = [...document.querySelectorAll<HTMLAnchorElement>("a")].find(el => el.textContent === "处理审核工单");
  expect(link?.href).toContain("order-from-old-page");
  expect([...document.querySelectorAll("td button")].some(el => el.textContent === "处理举报")).toBe(false);
  await act(async () => link!.click()); await tick();
  expect(document.body.textContent).toContain("举报材料快照");
  const orderButton = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent === text);
  expect(orderButton("审核处理")?.disabled).toBe(false);
  expect(orderButton("领取工单")?.disabled).toBe(true);
  expect(orderButton("核实执行结果")?.disabled).toBe(true);
  expect(orderButton("转派工单")).toBeUndefined();
  expect(document.body.textContent).not.toMatch(
    /本页功能|演示模式|Business workspace|重置演示数据|Prototype v/,
  );
  await act(async () => {
    await router.navigate({
      to: "/$module",
      params: { module: "accounts" },
      search: {},
    });
  });
  await tick();
  expect(document.querySelector("[data-slot=table]")).toBeTruthy();
  expect(document.querySelectorAll("[data-slot=table-body] tr")).toHaveLength(
    1,
  );
  expect(document.body.textContent).toContain("真实接口账号");
  const next = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "下一页",
  )!;
  await act(async () => next.click());
  await tick();
  expect(calls.some((url) => url.includes("accounts?") && new URL(url,"http://local").searchParams.get("page")==="2")).toBe(true);
  await act(async () => {
    await router.navigate({ to: "/$module", params: { module: "model-usage" },
      search: { tenant_id: "tenant-a", user_id: "alice", model: "qwen" } });
  });
  await tick();
  expect(calls.some(url => url.includes("model-usage/summary?tenant_id=tenant-a&user_id=alice&model=qwen"))).toBe(true);
  expect(host.textContent).not.toContain("请求明细");
  expect(host.textContent).not.toContain("request-free");
  expect(host.querySelector('[aria-label="已应用的筛选"]')?.textContent).toContain("用户 · alice");
  await act(async () => {await router.navigate({to:"/$module",params:{module:"billing"},search:{}});});
  await tick();
  const request = [...document.querySelectorAll("a")].find(a => a.textContent === "request-pilot");
  expect(request).toBeTruthy();
  await act(async () => request!.click());
  await tick();
  expect(document.querySelector("h1")?.textContent).toBe("单次调用账单");
  expect(document.body.textContent).toContain("已退回可用积分 0.000068");
  expect(calls.at(-1)).toContain("usage_id=19");
  expect(host.textContent).toContain("渠道未记录");
  expect(host.textContent).toContain("0.000032 积分 / 次");
  await act(async () => { await router.navigate({to:"/$module",params:{module:"prices"},search:{}}); });
  await tick();
  const priced=[...host.querySelectorAll("tbody tr")].find(r=>r.textContent?.includes("deepseek-on-bailian"));
  expect(priced?.textContent).toContain("阿里云百炼");
  expect(priced?.textContent).toContain("输入 0.123456 · 输出 0.8 积分 / 千 Token");
  const unpriced=[...host.querySelectorAll("tbody tr")].find(r=>r.textContent?.includes("pilot-pro"));
  expect(unpriced?.textContent).toContain("默认免费");
  expect(unpriced?.textContent).toContain("未配置");
  await act(async () => {await router.navigate({to:"/$module",params:{module:"billing"},search:{channel:"unknown",date_from:"2026-11-01",date_to:"2026-11-20",status:"settled"}});});
  await tick();
  expect(calls.at(-1)).toContain("model-usage?channel=unknown&date_from=2026-11-01&date_to=2026-11-20&status=settled");
  await act(async () => {await router.navigate({to:"/$module",params:{module:"billing"},search:{account_id:"wallet-a"}});});
  await tick();
  expect(host.textContent).toContain("可用积分2.4");
  const walletCard = (title: string) => [...host.querySelectorAll('[data-slot="card"]')].find(el =>
    el.querySelector('[data-slot="card-title"]')?.textContent === title)!;
  const walletPage = async (title: string, action: string) => {
    const button = [...walletCard(title).querySelectorAll("button")].find(el => (el.getAttribute("aria-label") || el.textContent) === action)!;
    await act(async () => button.click());
    await tick();
  };
  const requestsBeforeEditing = calls.length;
  await walletPage("账号调用记录", "编辑列");
  const timeOption = [...document.querySelectorAll('[aria-label="编辑列"] label')].find(el => el.textContent === "时间")!;
  await act(async () => timeOption.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  const headings = (name: string) => [...walletCard(name).querySelectorAll("th")].map(th => th.textContent);
  expect(document.querySelector('[aria-label="编辑列"] [role="checkbox"]')).toBeTruthy();
  expect(headings("账号调用记录")).not.toContain("时间");
  expect(headings("账号积分流水")).toContain("时间");
  expect(calls).toHaveLength(requestsBeforeEditing);
  await click("恢复默认");
  expect(headings("账号调用记录")).toContain("时间");
  expect(headings("账号调用记录")).not.toContain("预留（积分）");
  expect(calls).toHaveLength(requestsBeforeEditing);
  await walletPage("账号调用记录", "编辑列");
  await walletPage("账号调用记录", "下一页");
  expect(walletCard("账号调用记录").querySelector("tbody td")?.textContent).toBe("11");
  expect(walletCard("账号积分流水").querySelector("tbody td")?.textContent).toBe("1");
  expect(calls.at(-1)).toContain("execution_cursor=first-call");
  expect(host.textContent).toContain("second-call");
  expect(host.textContent).not.toContain("earlier entry");
  await walletPage("账号积分流水", "下一页");
  expect(calls.at(-1)).toContain("account_id=wallet-a&cursor=4");
  expect(host.textContent).toContain("earlier entry");
  expect(host.textContent).toContain("second-call");
  expect(host.textContent).not.toContain("first-call");
  await walletPage("账号调用记录", "上一页");
  expect(host.textContent).toContain("first-call");
  expect(host.textContent).toContain("earlier entry");
  const requestsBeforeRefresh = calls.length;
  await walletPage("账号调用记录", "刷新");
  expect(calls).toHaveLength(requestsBeforeRefresh + 1);
  expect(new URL(calls.at(-1)!, "http://local").searchParams.has("cursor")).toBe(false);
  expect(walletCard("账号积分流水").querySelector("tbody td")?.textContent).toBe("11");
  await walletPage("账号积分流水", "刷新");
  expect(calls).toHaveLength(requestsBeforeRefresh + 2);
  expect(new URL(calls.at(-1)!, "http://local").searchParams.get("cursor")).toBe("4");
  const size = walletCard("账号积分流水").querySelector('[role="combobox"]')!;
  await chooseSelect(size, "20");
  await tick();
  const params = new URL(calls.at(-1)!, "http://local").searchParams;
  expect(params.get("limit")).toBe("20");
  expect(params.has("cursor")).toBe(false);
  expect(walletCard("账号积分流水").textContent).toContain("opening entry");
}, 20000);

test.each([0, 502, 504])("replay after %i keeps the original request and protects the dialog", async (status) => {
  const { createRootRoute, createRouter } =
    await import("@tanstack/react-router");
  const { ActionDialog } = await import("@/live/shared/action-dialog");
  const { formSpec } = await import("@/live/shared/operations/forms");
  let count = 0;
  const requests: RequestInit[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      requests.push(init);
      if (++count === 1) {
        if (!status) throw new Error("lost response");
        return status === 502 ? new Response("<html>Bad Gateway</html>", { status })
          : Response.json({code: "admin_result_unknown", message: "结果未知", data: null}, { status });
      }
      return Response.json({ code: "real-result" });
    }),
  );
  function Page() {
    const [open, setOpen] = useState(true);
    return open ? (
      <ActionDialog
        spec={formSpec("cdk", "生成兑换码")}
        onClose={() => setOpen(false)}
        onSaved={() => setOpen(false)}
      />
    ) : (
      <p>已完成</p>
    );
  }
  const route = createRootRoute({ component: Page });
  const testRouter = createRouter({
    routeTree: route,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => root.render(<RouterProvider router={testRouter} />));
  await tick();
  await click("提交");
  await tick();
  expect(document.querySelector("[role=dialog]")?.textContent).toContain(
    "请求结果尚未确认",
  );
  await click("取消");
  await act(async () =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(document.querySelector("[role=dialog]")).toBeTruthy();
  await click("重试原请求");
  await tick();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(requests).toHaveLength(2);
  expect(requests[0].headers).toHaveProperty("Idempotency-Key", expect.any(String));
  expect(requests[1].headers).toEqual(requests[0].headers);
  expect(requests[1].body).toBe(requests[0].body);
  expect(host.textContent).toContain("已完成");
});

test.each([502, 504])("unclassified write after %i requires a successful status lookup and manual confirmation", async (status) => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { ActionDialog } = await import("@/live/shared/action-dialog");
  const { formSpec } = await import("@/live/shared/operations/forms");
  const saved = vi.fn();
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({code: "invalid_admin_response", message: "响应异常", data: null}, {status}))
    .mockResolvedValueOnce(new Response("", {status: 503}))
    .mockResolvedValueOnce(Response.json({code: "ok", message: "成功", data: {status: "pending"}}));
  vi.stubGlobal("fetch", fetch);
  function Page() {
    const [open, setOpen] = useState(true);
    return open && <ActionDialog spec={{ ...formSpec("catalog", "新建"), path: "product/catalog/custom", fields: [], body: () => ({ id: "item" }), statusPath: "product/catalog?q=item" }}
      onClose={() => setOpen(false)} onSaved={saved} />;
  }
  const testRouter = createRouter({routeTree: createRootRoute({component: Page}), history: createMemoryHistory()});
  await act(async () => root.render(<RouterProvider router={testRouter} />));
  await tick();
  await click("提交");
  expect(fetch).toHaveBeenCalledTimes(1);
  await click("查询业务状态");
  await click("取消");
  expect(document.querySelector("[role=dialog]")).toBeTruthy();
  expect(document.body.textContent).not.toContain("已核对状态，关闭");
  await click("查询业务状态");
  expect(document.body.textContent).toContain("当前业务状态");
  await click("已核对状态，关闭");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    ["/api/v1/product/catalog/custom", "POST"],
    ["/api/v1/product/catalog?q=item", "GET"],
    ["/api/v1/product/catalog?q=item", "GET"],
  ]);
  expect(saved).not.toHaveBeenCalled();
});

test("live form compares submitted values: amount formatting alone is not dirty", async () => {
  const { createRootRoute, createRouter } =
    await import("@tanstack/react-router");
  const { ActionDialog } = await import("@/live/shared/action-dialog");
  const { formSpec } = await import("@/live/shared/operations/forms");
  function Page() {
    const [open, setOpen] = useState(true);
    return open ? (
      <ActionDialog
        spec={formSpec("cdk", "生成兑换码")}
        onClose={() => setOpen(false)}
        onSaved={() => setOpen(false)}
      />
    ) : (
      <p>已关闭</p>
    );
  }
  const route = createRootRoute({ component: Page });
  const testRouter = createRouter({
    routeTree: route,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => root.render(<RouterProvider router={testRouter} />));
  await tick();
  const input = document.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "100.000000");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("取消");
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(host.textContent).toContain("已关闭");
});

test("邀请码权限读取失败时用通知提示并禁用发码，刷新成功后恢复", async () => {
  const { toast } = await import("sonner");
  const notification = vi.spyOn(toast, "error").mockImplementation(() => "invite-error");
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { OperationsPage } = await import("@/live/shared/operations/page");
  const message = "管理授权服务暂不可用，请稍后刷新。";
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: "management_unavailable", message, data: null }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [], policies: [{tenant_id:"t1"}] }));
  vi.stubGlobal("fetch", fetcher);
  const testRouter = createRouter({
    routeTree: createRootRoute({ component: () => <OperationsPage module="registration-invites" /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  try {
    await act(async () => root.render(<RouterProvider router={testRouter} />));
    await tick();
    expect(notification).toHaveBeenCalledWith(message);
    expect(host.textContent).not.toContain(message);
    const generate = [...host.querySelectorAll("button")].find(b => b.textContent === "批量生成")!;
    expect(generate.disabled).toBe(true);
    const refresh = host.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!;
    await act(async () => refresh.click());
    await tick();
    expect(generate.disabled).toBe(false);
  } finally {
    notification.mockRestore();
  }
});

test("已下架作品保留禁用的下架操作，点击不会打开写入表单", async () => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { OperationsPage } = await import("@/live/shared/operations/page");
  const items = [{ id: "online", name: "在线作品", status: "published", work_order_id: "published-attempt-2" }, { id: "offline", name: "历史作品", status: "removed" }];
  const request = vi.fn(async () => Response.json({ items }));
  vi.stubGlobal("fetch", request);
  const testRouter = createRouter({
    routeTree: createRootRoute({ component: () => <OperationsPage module="publications" /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => root.render(<RouterProvider router={testRouter} />));
  await tick();
  const buttons = [...host.querySelectorAll("tbody button")].filter(button => button.textContent === "下架作品") as HTMLButtonElement[];
  expect(buttons.map(button => button.disabled)).toEqual([false, true]);
  const history = [...host.querySelectorAll("tbody a")].filter(link => link.textContent === "查看发布审核记录");
  expect(history).toHaveLength(1);
  expect(history[0].getAttribute("href")).toContain("record=published-attempt-2");
  const calls = request.mock.calls.length;
  await act(async () => buttons[1].click());
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(request).toHaveBeenCalledTimes(calls);
});

test("客服单默认打开会话，显式关联审核保留同请求核实与历史附件", async () => {
  const { toast } = await import("sonner");
  const notification = vi.spyOn(toast, "error").mockImplementation(() => "ticket-request-error");
  const ticket = { id: "ticket-1", subject: "退款进度", status: "open", can_create_work_order: true, messages: [
    { id: "msg-1", author_role: "user", text: "请核对该订单", attachments: ["asset-1"] },
  ] };
  const posts: { body: string; key: string | null }[] = [];
  const incompleteReceipts = [
    { can_open_work_order: true }, { can_open_work_order: true, work_order_id: 42 },
    { can_open_work_order: true, work_order_id: "  " }, { work_order_id: "support-order-1" },
  ];
  const api = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/login/password")) return Response.json({ session_token: "ams-test", expires_at: new Date(Date.now() + 60000).toISOString() });
    if (url.endsWith("/ensure-review")) {
      posts.push({ body: String(options?.body), key: new Headers(options?.headers).get("Idempotency-Key") });
      if (posts.length === 1) throw new Error("响应中断");
      if (posts.length <= incompleteReceipts.length + 1) return Response.json(incompleteReceipts[posts.length - 2]);
      return Response.json({ work_order_id: "support-order-1", can_open_work_order: true });
    }
    if (url.endsWith("/assets/asset-1")) return Response.json({ url: "/fixture/asset-1.png" });
    if (url.endsWith("/tickets/ticket-1")) return Response.json(ticket);
    if (url.includes("/tickets?")) return Response.json({ items: [
      ticket, { ...ticket, id: "restricted", can_create_work_order: false, work_order_id: "hidden", can_open_work_order: false },
      { ...ticket, id: "closed", status: "closed", can_create_work_order: false, work_order_id: "closed-review", can_open_work_order: true },
    ] });
    if (url.endsWith("/work-orders/closed-review")) return Response.json({
      id: "closed-review", domain: "support", source: "support", case_id: "closed", state: "completed", conclusion: "approved",
      reason: "退款审核通过", actor_id: "reviewer", assignee: "reviewer",
      evidence: { subject: ticket.subject, ticket_status: "closed", messages: ticket.messages }, config: { reviewers: ["reviewer"] },
    });
    if (url.endsWith("/work-orders/support-order-1")) return Response.json({
      id: "support-order-1", domain: "support", source: "support", case_id: ticket.id,
      state: "assigned", evidence: { subject: ticket.subject, ticket_status: "open", messages: ticket.messages },
    });
    return Response.json({ items: [] });
  });
  vi.stubGlobal("fetch", api);
  router.update({ history: createMemoryHistory({ initialEntries: ["/tickets"] }) });
  await act(async () => root.render(<ThemeProvider defaultTheme="dark"><DirectionProvider><AdminSession onAuthenticated={() => router.history.replace("/")}>
    <RouterProvider router={router} /></AdminSession></DirectionProvider></ThemeProvider>));
  await tick(); await submitLogin("ui", "example"); await tick();
  expect(router.state.location.pathname).toBe("/");
  await act(async () => router.navigate({ to: "/$module", params: { module: "tickets" }, search: {} })); await tick();
  const list = [...host.querySelectorAll("tbody tr")];
  expect(list[1].textContent).not.toContain("关联审核工单");
  expect(list[1].querySelector("a")).toBeNull();
  const completed = [...list[2].querySelectorAll("a")].find(a => a.textContent === "关联审核工单")!;
  await act(async () => completed.click()); await tick();
  expect(router.state.location.search).toMatchObject({ source: "support", record: "closed-review" });
  const history = host.querySelector('section[aria-label="工单详情"]')!;
  expect(history.textContent).toContain("退款审核通过");
  expect(history.textContent).not.toContain("提交审核决定");
  expect(history.querySelector("details")?.open).toBe(true);
  await act(async () => router.navigate({ to: "/$module", params: { module: "tickets" }, search: {} })); await tick();
  await click("退款进度"); await tick();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("请核对该订单");
  expect(dialog.textContent).toContain("回复用户");
  expect(dialog.querySelector("textarea")).not.toBeNull();
  // 回复待决记录由 crypto.subtle.digest 异步恢复，期间对话框处于忙碌态，取消无效；act 不会等待，负载下须轮询到输入框解锁。
  await vi.waitFor(() => expect(dialog.querySelector("textarea")!.disabled).toBe(false), { timeout: 5000 });
  await click("查看附件");
  expect(dialog.querySelector('img[alt="工单附件"]')?.getAttribute("src")).toBe("/fixture/asset-1.png");
  await click("取消"); await tick();
  expect(posts).toHaveLength(0);
  await click("关联审核工单");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  for (const _receipt of incompleteReceipts) {
    await click("核实同一请求"); await tick();
    expect(router.state.location.pathname).toBe("/tickets");
    expect(host.textContent).not.toContain("回执不完整");
    expect(notification).toHaveBeenLastCalledWith(expect.stringContaining("回执不完整"), expect.objectContaining({id:expect.any(String)}));
    const start = [...host.querySelectorAll("button")].find(b => b.textContent === "关联审核工单");
    expect(start?.disabled).toBe(true);
  }
  await click("核实同一请求"); await tick();
  expect(posts).toHaveLength(incompleteReceipts.length + 2);
  expect(posts[0].key).toBeTruthy();
  for (const post of posts) expect(post).toEqual(posts[0]);
  expect(JSON.parse(posts[0].body)).toEqual({});
  expect(router.state.location.pathname).toBe("/work-orders");
  expect(router.state.location.search).toMatchObject({ source: "support", record: "support-order-1" });
  expect(document.querySelector('[aria-label="客服审核材料"]')?.textContent).toContain("退款进度");
  expect(document.body.textContent).toContain("请核对该订单");
  notification.mockRestore();
});

test("内测邀请码复制当前文案与原码，编辑内容后重新读取列表", async () => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { OperationsPage } = await import("@/live/shared/operations/page");
  const code = "ABCD-2345-EFGH-6789-JKLM";
  let row = { id: "1", code, state: "active", share_text: "欢迎 🎉", policy_tenant_id: "t1", revision: 0 };
  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    if (init?.method === "PATCH") {
      const body = JSON.parse(init.body);
      writes.push(body);
      row = { ...row, share_text: body.share_text, revision: row.revision + 1 };
      return Response.json(row);
    }
    return Response.json({ items: [row], policies: [{ tenant_id: "t1" }], next_cursor: "" });
  }));
  const testRouter = createRouter({
    routeTree: createRootRoute({ component: () => <OperationsPage module="registration-invites" /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  try {
    await act(async () => root.render(<RouterProvider router={testRouter} />));
    await tick();
    const changeCount = async (value: string) => {
      const input = document.querySelector('input[type="number"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const { toast } = await import("sonner");
    const notification = vi.spyOn(toast, "error");
    await click("批量生成");
    await click("提交");
    expect(notification).toHaveBeenCalledWith("请选择邀请规则。", expect.anything());
    notification.mockRestore();
    await click("取消");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await click("批量生成");
    await changeCount("15");
    await click("取消");
    await click("继续编辑");
    expect(document.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe("15");
    await changeCount("10");
    await click("取消");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await click("批量生成");
    await changeCount("17");
    await click("取消");
    await click("放弃修改");
    await click("批量生成");
    expect(document.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe("10");
    await click("取消");
    await click("一键复制");
    expect(writeText).toHaveBeenLastCalledWith("欢迎 🎉\n" + code);
    await click(code);
    const inviteAction = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === label);
    expect(inviteAction("暂停邀请码")?.disabled).toBe(false);
    expect(inviteAction("恢复邀请码")?.disabled).toBe(true);
    await click("编辑内容");
    const content = document.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(content, "专属邀请 💌");
      content.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("提交");
    await tick();
    expect(writes).toEqual([{ revision: 0, share_text: "专属邀请 💌" }]);
    await click("一键复制");
    expect(writeText).toHaveBeenLastCalledWith("专属邀请 💌\n" + code);
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("短信登录复用未确认的请求，换号清除验证码，登录后验证运营权限", async () => {
  const sent: {phone: string; request_id: string}[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/config")) return Response.json({methods: {sms: true}});
    if (url.endsWith("/sms/challenges")) {
      sent.push(JSON.parse(String(init.body)));
      if (sent.length === 1) throw new Error("response lost");
      return Response.json({challenge_id: "challenge-" + sent.length, retry_after: 60});
    }
    if (url.endsWith("/login/sms")) {
      expect(JSON.parse(String(init.body))).toEqual({challenge_id: "challenge-3", code: "001234"});
      return Response.json({session_token: "ams-example", expires_at: new Date(Date.now() + 60000).toISOString()});
    }
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer ams-example");
    return Response.json({});
  });
  const input = async (id: string, value: string) => {
    const element = host.querySelector<HTMLInputElement>(id)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", {bubbles: true}));
    });
  };
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<AdminSession>运营首页</AdminSession>));
  await click("手机号验证码");
  await input("#login-phone", "13800000000");
  await click("获取验证码");
  await click("核实发送请求");
  expect(sent[1]).toEqual(sent[0]);
  expect(host.textContent).toContain("60 秒后重发");
  await input("#login-code", "001234");
  await input("#login-phone", "13900000000");
  expect(host.querySelector<HTMLInputElement>("#login-code")!.value).toBe("");
  expect([...host.querySelectorAll("button")].find(b => b.textContent === "登录")!.disabled).toBe(true);
  await click("获取验证码");
  expect(sent[2].phone).toBe("+8613900000000");
  expect(sent[2].request_id).not.toBe(sent[1].request_id);
  await input("#login-code", "001234");
  await click("登录");
  expect(host.textContent).toBe("运营首页");
  expect(fetcher.mock.calls.slice(-3).map(([url]) => url)).toEqual([
    "/api/v1/admin-auth/login/sms", "/api/v1/admin-auth/me", "/api/v1/product/overview",
  ]);
});

async function fillBoundInput(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", {bubbles: true}));
  });
}
test("绑定手机号弹窗统一处理取消、关闭、Esc 和还原后的遮罩关闭", async () => {
  function Binding() {
    const [open, setOpen] = useState(true);
    return open ? <BindPhone token="ams-test" user={{id: "dealer", revision: 2}}
      close={() => setOpen(false)} saved={() => setOpen(false)} /> : <button onClick={() => setOpen(true)}>打开绑定</button>;
  }
  await act(async () => root.render(<Binding />));
  await click("取消");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await click("打开绑定");
  await fillBoundInput('input[type="tel"]', "13800000000");
  await act(async () => document.querySelector<HTMLButtonElement>("[data-slot=dialog-close]")!.click());
  expect(document.querySelector("[role=alertdialog]")!.textContent).toContain("有未保存的修改");
  await click("继续编辑");
  expect(document.querySelector<HTMLInputElement>('input[type="tel"]')!.value).toBe("13800000000");
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true})); });
  await click("放弃修改");
  await click("打开绑定");
  expect(document.querySelector<HTMLInputElement>('input[type="tel"]')!.value).toBe("");
  await fillBoundInput('input[type="tel"]', "13900000000");
  await fillBoundInput('input[type="tel"]', "");
  await tick();
  await act(async () => {
    document.querySelector("[data-slot=dialog-overlay]")!.dispatchEvent(new MouseEvent("pointerdown", {bubbles: true, button: 0}));
  });
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

test("绑定手机号发送和提交期间限制关闭，发码响应丢失后只核实原请求", async () => {
  const user = {id: "dealer", revision: 2};
  const close = vi.fn(), saved = vi.fn();
  const sent: Record<string, unknown>[] = [];
  let finish!: (reply: Response) => void;
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/phone/challenges")) {
      sent.push(JSON.parse(String(init.body)));
      if (sent.length === 1) throw new Error("response lost");
      return Response.json({challenge_id: "challenge", retry_after: 60, delivery: "sent"});
    }
    if (url.endsWith("/phone/confirm/challenge")) {
      expect(init.method).toBe("GET");
      return Response.json({bound: true});
    }
    expect(url.endsWith("/phone/confirm")).toBe(true);
    expect(JSON.parse(String(init.body))).toEqual({revision: 2, phone: "+8613900000000", challenge_id: "challenge", code: "001234"});
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<BindPhone token="ams-test" user={user} close={close} saved={saved}/>));
  await fillBoundInput('input[type="tel"]', "13900000000");
  await click("获取验证码");
  await click("取消");
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(close).not.toHaveBeenCalled();
  await click("核实同一发送请求");
  expect(sent).toHaveLength(2);
  expect(sent[0]).toMatchObject({purpose: "bind-new", phone: "+8613900000000", revision: 2});
  expect(sent[1]).toEqual(sent[0]);
  await fillBoundInput('input[autocomplete="one-time-code"]', "001234");
  await click("确认绑定");
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true})); });
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(close).not.toHaveBeenCalled();
  await act(async () => finish(new Response("response lost", {status: 502})));
  await click("取消");
  expect(close).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
  await click("核实绑定结果");
  expect(saved).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(4);
});

test("邀请码搜索回到首页，翻页保留组合条件，重置清空查询", async () => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { OperationsPage } = await import("@/live/shared/operations/page");
  const requests: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    requests.push(new URL(url, "http://local").searchParams);
    return Response.json({ items: [], policies: [{ tenant_id: "t1" }], next_cursor: requests.at(-1)!.get("cursor") === "12" ? "24" : "12" });
  }));
  const testRouter = createRouter({
    routeTree: createRootRoute({ component: () => <OperationsPage module="registration-invites" /> }),
    history: createMemoryHistory({ initialEntries: ["/?policy_tenant_id=t1&status=used&cursor=old"] }),
  });
  await act(async () => root.render(<RouterProvider router={testRouter} />));
  await tick();
  const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索"]')!;
  const toolbar = host.querySelector('[aria-label="筛选与操作"]')!;
  expect(toolbar.textContent).toContain("批量生成");
  expect(host.querySelector("header")).toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "  abcd  ");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="查询"]')!.click());
  await tick();
  expect(Object.fromEntries(requests.at(-1)!)).toEqual({ policy_tenant_id: "t1", q: "abcd", status: "used", limit: "10" });
  const choosePage = async (number: number) => {
    const picker = host.querySelector('[role="combobox"][aria-label="选择页码"]')!;
    await chooseSelect(picker, String(number));
    await tick();
  };
  const options = async () => {
    const picker = host.querySelector('[role="combobox"][aria-label="选择页码"]')!;
    await act(async () => { picker.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowDown", bubbles:true})); });
    const values = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'), option => option.dataset.value);
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true})); });
    return values;
  };
  expect(await options()).toEqual(["1","2"]);
  await choosePage(2);
  expect(Object.fromEntries(requests.at(-1)!)).toEqual({ policy_tenant_id: "t1", q: "abcd", status: "used", cursor: "12", limit: "10" });
  await choosePage(3);
  expect(requests.at(-1)!.get("cursor")).toBe("24");
  await choosePage(1);
  expect(requests.at(-1)!.has("cursor")).toBe(false);
  expect(await options()).toEqual(["1","2","3"]);
  await choosePage(3);
  expect(requests.at(-1)!.get("cursor")).toBe("24");
  const size = host.querySelector('nav[aria-label="分页"] [role="combobox"]:not([aria-label="选择页码"])')!;
  await chooseSelect(size, "20");
  await tick();
  expect(Object.fromEntries(requests.at(-1)!)).toEqual({ policy_tenant_id: "t1", q: "abcd", status: "used", limit: "20" });
  await chooseSelect(size, "10");
  await tick();
  expect(Object.fromEntries(requests.at(-1)!)).toEqual({ policy_tenant_id: "t1", q: "abcd", status: "used", limit: "10" });
  expect(host.querySelector('[aria-label="分页"]')?.textContent).toContain("第 1 页");
  await click("重置筛选");
  await tick();
  expect(Object.fromEntries(requests.at(-1)!)).toEqual({ limit: "10" });
  expect(search.value).toBe("");
});

test("推流作品支持本页全选，刷新清空选择并应用最新写权限", async () => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { Analytics } = await import("@/live/domains/analytics/dashboard");
  let writable = true;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    works: ["甲", "乙"].map(id => ({id, name: id})), can_write: writable,
    push_page: 2, push_page_size: 20, push_total: 22,
  })));
  const testRouter = createRouter({
    routeTree: createRootRoute({validateSearch: s => s, component: Analytics}),
    history: createMemoryHistory({initialEntries: ["/?view=push&push_page=2"]}),
  });
  await act(async () => root.render(<RouterProvider router={testRouter}/>));
  await tick();
  const box = (label: string) => host.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="' + label + '"]')!;
  const boost = () => [...host.querySelectorAll("button")].find(b => b.textContent === "批量加精")!;
  expect(boost().disabled).toBe(true);
  expect(host.querySelector("tbody tr")?.children[1].textContent).toBe("21");
  await act(async () => box("选择 甲").click());
  expect(box("选择本页作品").getAttribute("aria-checked")).toBe("mixed");
  expect(boost().disabled).toBe(false);
  await act(async () => box("选择本页作品").click());
  expect(checked(box("选择 乙"))).toBe(true);
  writable = false;
  await click("刷新");
  await tick();
  expect(checked(box("选择本页作品"))).toBe(false);
  expect(box("选择本页作品").disabled).toBe(true);
  expect(box("选择 甲").disabled).toBe(true);
  expect(boost().disabled).toBe(true);
});

test("自定义看板范围按北京时间自然日最多 92 天，超出时提示且不发请求", async () => {
  const { toast } = await import("sonner");
  const notification = vi.spyOn(toast, "error");
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { Analytics } = await import("@/live/domains/analytics/dashboard");
  const fetcher = vi.fn(async (_url: unknown) => Response.json({ range: "custom", kpis: {} }));
  vi.stubGlobal("fetch", fetcher);
  const open = async (from: string, to: string) => {
    fetcher.mockClear();
    const testRouter = createRouter({
      routeTree: createRootRoute({validateSearch: s => s, component: Analytics}),
      history: createMemoryHistory({initialEntries: ["/?view=overview&range=custom&from=" + from + "&to=" + to]}),
    });
    await act(async () => root.render(<RouterProvider router={testRouter}/>));
    await tick();
  };
  const dashboardCalls = () => fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.includes("/dashboard"));
  await open("2026-08-01", "2026-11-01");
  expect(notification).toHaveBeenCalledWith(expect.stringContaining("自定义时间范围最多 92 天"), expect.any(Object));
  expect(host.textContent).not.toContain("自定义时间范围最多 92 天");
  expect(dashboardCalls()).toEqual([]);
  await open("2026-08-01", "2026-10-31");
  expect(host.textContent).not.toContain("自定义时间范围最多 92 天");
  expect(host.textContent).toContain("按北京时间自然日统计");
  expect(dashboardCalls().some(url => url.includes("from=2026-08-01") && url.includes("to=2026-10-31"))).toBe(true);
  // Older links that carry instants open on their Shanghai dates.
  await open("2026-07-31T16:00:00.000Z", "2026-08-01T15:59:59.000Z");
  expect(dashboardCalls().some(url => url.includes("from=2026-08-01") && url.includes("to=2026-08-01"))).toBe(true);
  notification.mockRestore();
});

test("客户批量停用仅提交本页选中的正常账号，翻页会清空选择", async () => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { OperationsPage } = await import("@/live/shared/operations/page");
  const writes: unknown[] = [];
  const account = (id: string, product_status = "active") => ({id, display: {name: id}, product_status});
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    if (init.method === "POST") {
      expect(String(url)).toMatch(/accounts\/batch-suspend$/);
      writes.push(JSON.parse(init.body));
      return Response.json({succeeded: 2, results: []});
    }
    return Response.json(new URL(String(url), "http://local").searchParams.get("page")==="2"
      ? {items: [account("C")]} : {items: [account("A"), account("B"), account("D", "suspended")], next_cursor: "next"});
  }));
  const testRouter = createRouter({
    routeTree: createRootRoute({validateSearch: s => s, component: () => <OperationsPage module="accounts"/>}),
    history: createMemoryHistory({initialEntries: ["/"]}),
  });
  await act(async () => root.render(<RouterProvider router={testRouter}/>));
  await tick();
  const all = () => host.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="选择本页可停用账号"]')!;
  const row = (name: string) => host.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="选择 ' + name + '"]')!;
  const toggle = (el: HTMLElement) => act(async () => el.click());
  const bulk = () => [...host.querySelectorAll("button")].find(b => b.textContent?.startsWith("停用选中账号"))!;
  expect(bulk().previousElementSibling?.textContent).toBe("创建账号");
  expect(bulk().disabled).toBe(true);
  expect(row("D").disabled).toBe(true);
  await toggle(row("A"));
  expect(all().getAttribute("aria-checked")).toBe("mixed");
  await toggle(all());
  expect(checked(all())).toBe(true);
  expect(checked(row("B"))).toBe(true);
  expect(checked(row("D"))).toBe(false);
  await toggle(bulk());
  await fillBoundInput('[role="dialog"] textarea', "批量原因");
  await click("提交");
  await tick();
  expect(writes).toEqual([{ids: ["A", "B"], reason: "批量原因"}]);
  expect(bulk().disabled).toBe(true);
  await toggle(all());
  await click("下一页");
  await tick();
  expect(checked(row("C"))).toBe(false);
  expect(bulk().disabled).toBe(true);
});

test("创建客户账号时可录入完整资料，取消及改回原值按实际提交数据判断", async () => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { OperationsPage } = await import("@/live/shared/operations/page");
  const upload = await import("@/live/shared/account-avatar");
  const avatar = "data:image/webp;base64,AAAA";
  const readAvatar = vi.spyOn(upload, "avatarFromFile").mockResolvedValue(avatar);
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    if (init.method === "POST") {
      expect(String(url)).toMatch(/accounts\/create$/);
      writes.push(JSON.parse(init.body));
      return Response.json({id: "created"});
    }
    return Response.json({items: [{id: "existing", product_status: "active"}], total: 1});
  }));
  const testRouter = createRouter({
    routeTree: createRootRoute({component: () => <OperationsPage module="accounts"/>}),
    history: createMemoryHistory({initialEntries: ["/"]}),
  });
  try {
    await act(async () => root.render(<RouterProvider router={testRouter}/>));
    await tick();
    await click("创建账号");
    await fillBoundInput("form textarea", "简介");
    await click("取消");
    await click("继续编辑");
    expect(document.querySelector("textarea")?.value).toBe("简介");
    await fillBoundInput("form textarea", "");
    await click("取消");
    expect(document.querySelector("[role=dialog]")).toBeNull();

    await click("创建账号");
    await fillBoundInput('input[maxlength="200"]', "新客户");
    await fillBoundInput('input[type="email"]', "New@example.test");
    await fillBoundInput('input[type="password"]', "local-password");
    await fillBoundInput('input[type="tel"]', "+8613800000000");
    await fillBoundInput('input[maxlength="15"]', "Reader_01");
    await fillBoundInput("form textarea", "多行\n简介");
    const file = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(file, "files", {value: [new File(["image"], "avatar.png", {type: "image/png"})]});
    await act(async () => { file.dispatchEvent(new Event("change", {bubbles: true})); });
    expect(document.querySelector<HTMLImageElement>('img[alt="当前头像"]')?.src).toBe(avatar);
    await click("提交");
    await tick();
    expect(writes).toEqual([{name: "新客户", email: "new@example.test", password: "local-password", phone: "+8613800000000",
      xiaohongshu_id: "reader_01", display_bio: "多行\n简介", display_avatar: avatar, is_beta: false}]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  } finally { readAvatar.mockRestore(); }
});

test("客户账号：姓名只读详情、抽屉保存保护、停用开关仅操作当前行", async () => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { OperationsPage } = await import("@/live/shared/operations/page");
  const account = {id:"current",revision:3,display:{name:"测试客户",bio:"原简介",avatar:"/fixture.png"},is_beta:false,product_status:"active",online_ms:60000,xiaohongshu_id:null};
  let detailEmail = "customer@example.test", detailPhone = "13800138000", failDetail = false;
  const other = {...account,id:"other",display:{name:"其他客户"}};
  const writes: {url:string,body: Record<string, unknown>,key:string}[] = [];
  let finish: (() => void) | undefined, unknown = false, deleted = false, deleteAttempts = 0;
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    if (init.method === "DELETE") {
      writes.push({url:String(url),body:JSON.parse(init.body),key:init.headers["Idempotency-Key"]});
      if (++deleteAttempts === 1) throw Error("response lost");
      deleted = true;
      return Response.json({id:account.id, product_status:"deleted"});
    }
    if (init.method === "PATCH") {
      const body = JSON.parse(init.body);
      writes.push({url:String(url),body,key:init.headers["Idempotency-Key"]});
      if (body.xiaohongshu_id && !unknown) {
        await new Promise<void>(resolve => {finish=resolve;});
        unknown=true;
        throw Error("response lost");
      }
      if ("display_bio" in body) account.display.bio = body.display_bio;
      if ("display_avatar" in body) account.display.avatar = body.display_avatar;
      if (body.email) detailEmail = body.email;
      if ("phone" in body) detailPhone = body.phone;
      if (body.is_beta != null) account.is_beta = body.is_beta;
      if (body.status) account.product_status = body.status;
      if ("xiaohongshu_id" in body) account.xiaohongshu_id = body.xiaohongshu_id;
      if (body.display_name) { account.display.name = body.display_name; account.revision++; }
      return Response.json({id:account.id});
    }
    if (failDetail && String(url).endsWith("/current")) return Response.json({error:{message:"详情暂不可用"}}, {status:503});
    return Response.json(String(url).endsWith("/current")
      ? {...account,revision:account.revision+1,email:detailEmail,phone:detailPhone,upstream_user_id:"upstream-current",sort_time:"private-sort-marker",days:[{day:"2026-11-18",active_ms:60000}],actions:[{action:"account_create",actor_id:"fixture-admin"}]}
      : {items:deleted ? [other] : [account,other],total:deleted ? 1 : 2});
  }));
  const testRouter = createRouter({
    routeTree:createRootRoute({validateSearch: s => s, component:()=> <OperationsPage module="accounts"/>}),
    history:createMemoryHistory({initialEntries:["/"]}),
  });
  await act(async()=>root.render(<RouterProvider router={testRouter}/>));
  await tick();
  const dialog=()=>document.querySelector<HTMLElement>('[role="dialog"]')!;
  const button=(name:string,scope:Element=document.body)=>[...scope.querySelectorAll("button")].find(el=>el.textContent?.trim()===name)!;
  const firstRow=()=>host.querySelector("tbody tr")!;
  const edit=()=>act(async()=>button("编辑",firstRow()).click());
  const xhs=()=>dialog().querySelector<HTMLInputElement>('input[maxlength="15"]')!;
  const name=()=>dialog().querySelector<HTMLInputElement>('input[maxlength="200"]')!;
  const textValue=async(input: HTMLInputElement|HTMLTextAreaElement, value: string)=>{
    await act(async()=>{
      Object.getOwnPropertyDescriptor(input instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype,"value")!.set!.call(input,value);
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
  };
  await act(async()=>button("删除",firstRow()).click());
  expect(dialog().textContent).toContain("历史记录将保留");
  await click("取消");
  expect(writes).toHaveLength(0);
  await click("测试客户");
  await tick();
  expect(dialog().querySelector("dl dt")?.nextElementSibling?.tagName).toBe("DD");
  expect(dialog().textContent).toContain("customer@example.test");
  expect(dialog().textContent).not.toContain("private-sort-marker");
  await click("取消");
  await tick();
  failDetail = true;
  await edit();
  expect(dialog().textContent).toContain("详情暂不可用");
  expect(dialog().querySelector("form")).toBeNull();
  failDetail = false;
  await click("重试");
  expect(button("保存修改",dialog()).disabled).toBe(true);
  const email=()=>dialog().querySelector<HTMLInputElement>('input[type="email"]')!;
  const phone=()=>dialog().querySelector<HTMLInputElement>('input[maxlength="16"]')!;
  expect(email().value).toBe("customer@example.test");
  expect(phone().value).toBe("13800138000");
  expect(dialog().textContent).toContain("upstream-current");
  expect(dialog().textContent).toContain("2026-11-18");
  expect(dialog().textContent).toContain("fixture-admin");
  expect(dialog().textContent).not.toContain("private-sort-marker");
  const beta=()=>dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  await act(async()=>beta().click());
  expect(xhs().disabled).toBe(false);
  expect(dialog().querySelector('[role="switch"]')).toBeNull();
  await click("关闭");
  await click("继续编辑");
  expect(beta().getAttribute("aria-checked")).toBe("true");
  await act(async()=>beta().click());
  expect(button("保存修改",dialog()).disabled).toBe(true);
  await click("关闭");
  expect(dialog()).toBeNull();
  await edit();
  await textValue(xhs(),"  first  ");
  await click("关闭");
  await click("放弃修改");
  await edit();
  expect(xhs().value).toBe("");
  await textValue(xhs(),"  xhs_once  ");
  await textValue(name(),"新显示名");
  await act(async()=>beta().click());
  await click("保存修改");
  expect(button("关闭",dialog()).disabled).toBe(true);
  await act(async()=>finish!());
  expect(button("关闭",dialog()).disabled).toBe(true);
  await click("重试原请求");
  const combined = {display_name:"新显示名",revision:4,is_beta:true,expected_beta:false,xiaohongshu_id:"xhs_once"};
  expect(writes.map(w=>w.body)).toEqual([combined,combined]);
  expect(writes[0].key).toBe(writes[1].key);
  await tick();
  await edit();
  expect(name().value).toBe("新显示名");
  expect(xhs().value).toBe("xhs_once");
  const bio = () => dialog().querySelector<HTMLTextAreaElement>('textarea[maxlength="2000"]')!;
  expect(bio().value).toBe("原简介");
  expect(dialog().querySelector("img")?.getAttribute("src")).toBe("/fixture.png");
  await textValue(bio(),"更新的简介");
  await click("移除头像");
  await textValue(xhs(),"new_binding");
  await textValue(phone(),"");
  await textValue(email(),"new@example.test");
  await act(async()=>beta().click());
  await click("保存修改");
  expect(writes.at(-1)?.body).toEqual({is_beta:false,expected_beta:true,revision:5,display_bio:"更新的简介",display_avatar:"",email:"new@example.test",phone:null,xiaohongshu_id:"new_binding"});
  await tick();
  await act(async()=>host.querySelector<HTMLInputElement>('[aria-label="选择 其他客户"]')!.click());
  await edit();
  expect(bio().value).toBe("更新的简介");
  expect(dialog().querySelector("img")).toBeNull();
  expect(email().value).toBe("new@example.test");
  expect(phone().value).toBe("");
  expect(xhs().value).toBe("new_binding");
  await click("关闭");
  await act(async()=>firstRow().querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await textValue(dialog().querySelector("textarea")!,"运营核查");
  await click("提交");
  expect(writes.at(-1)).toMatchObject({url:"/api/v1/product/accounts/current",body:{status:"suspended",expected_status:"active",reason:"运营核查"}});
  await tick();
  expect(firstRow().querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  await act(async()=>firstRow().querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await click("提交");
  await click("确认执行");
  expect(writes.at(-1)).toMatchObject({url:"/api/v1/product/accounts/current",body:{status:"active",expected_status:"suspended"}});
  await tick();
  await act(async()=>button("删除",firstRow()).click());
  await click("确认删除");
  expect(button("取消",dialog()).disabled).toBe(true);
  await click("重试原请求");
  await tick();
  expect(writes.at(-1)).toMatchObject({url:"/api/v1/product/accounts/current",body:{expected_status:"active"}});
  expect(writes.at(-1)?.key).toBe(writes.at(-2)?.key);
  expect(host.textContent).not.toContain("新显示名");
  expect(host.textContent).toContain("其他客户");
});

test("统计排行保留筛选下钻账号，区分未采集 Token 和已知大整数，并可恢复已变化的游标", async () => {
  const { toast } = await import("sonner");
  const notification = vi.spyOn(toast, "error");
  const calls: URL[] = [];
  const window = {date_from:"2026-11-02",date_to:"2026-11-08"};
  const account = {id:"acc-a",account_id:"acc-a",account_name:"样例账号",tenant_id:"t1",user_id:"u1",upstream_user_id:"u1",product_status:"active"};
  const model = {user_count:"2",request_count:"2",complete_count:"1",partial_count:"0",missing_count:"1",
    total_tokens:"9007199254740993",input_tokens:"9007199254740991",output_tokens:"2",coverage_pct:"50.00",tokens_per_request:"9007199254740993",tokens_per_user:"4503599627370496.50"};
  const content = {complete:false,categories:[],total_bytes:"1048576",asset_bytes:"0",message_count:"0",conversation_count:"0",work_count:"1"};
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => {
    const url = new URL(raw,"http://local"); calls.push(url);
    if (url.pathname.endsWith("/login/password")) return Response.json({session_token:"stats-ui",expires_at:new Date(Date.now()+60_000).toISOString()});
    if (url.pathname.endsWith("/data-statistics/users")) {
      if (url.searchParams.has("cursor")) return Response.json({error:{code:"statistics_changed",message:"排行已更新"}},{status:409});
      return Response.json({ready:true,window,items:[{...account,...model,...content},{tenant_id:"t1",user_id:"old",request_count:"1",total_tokens:null}],next_cursor:"changed"});
    }
    if (url.pathname.endsWith("/data-statistics/overview") || url.pathname.endsWith("/accounts/acc-a/data-statistics"))
      return Response.json({window,model,content,trend:[],by_model:[],by_channel:[],by_purpose:[],as_of:"2026-11-08T08:00:00Z"});
    if (url.pathname.endsWith("/accounts/acc-a")) return Response.json(account);
    return Response.json({items:[]});
  }));
  router.update({history:createMemoryHistory({initialEntries:["/data-statistics?date_from=2026-11-02&date_to=2026-11-08&model=m"]})});
  await act(async () => root.render(<ThemeProvider defaultTheme="dark"><DirectionProvider><AdminSession><RouterProvider router={router}/></AdminSession></DirectionProvider></ThemeProvider>));
  await tick(); await submitLogin("ui","pass"); await tick();
  expect(host.textContent).toContain("9,007,199,254,740,993");
  expect(host.textContent).toContain("4,503,599,627,370,496.5");
  expect(host.textContent).toContain("部分 0 次 · 缺失 1 次");
  expect(host.textContent).toContain("历史内容回填中");
  await act(async () => {await router.navigate({to:"/$module",params:{module:"data-statistics"},search:{view:"users",...window,model:"m"}});}); await tick();
  const unlinked = [...host.querySelectorAll("tr")].find(r=>r.textContent?.includes("未关联账号"));
  expect(unlinked?.textContent).toContain("—");
  await click("下一页"); await tick();
  expect(notification).toHaveBeenCalledWith("排行已更新", expect.any(Object));
  expect(host.textContent).not.toContain("排行已更新");
  const failureNotice = notification.mock.calls.find(([message]) => message === "排行已更新")!;
  const retry = failureNotice[1]?.action as Action;
  await act(async () => retry.onClick({} as never)); await tick();
  expect(calls.at(-1)?.searchParams.has("cursor")).toBe(false);
  const user = [...host.querySelectorAll("a")].find(a=>a.textContent === "样例账号");
  expect(user?.href).toContain("record=acc-a");
  await act(async()=>user!.click()); await tick();
  const request = calls.find(url=>url.pathname.endsWith("/accounts/acc-a/data-statistics"));
  expect(request?.searchParams.get("model")).toBe("m");
  expect(request?.searchParams.get("tenant_id")).toBe("t1");
  expect(request?.searchParams.get("date_from")).toBe(window.date_from);
  expect(document.querySelector('[role=dialog]')?.textContent).toContain("期间模型用量");
  notification.mockRestore();
});

test("送审状态与可见范围表头可多选，切换条件从首页读取，清除状态后查询全部", async () => {
  const {createRootRoute, createRouter} = await import("@tanstack/react-router");
  const {OperationsPage} = await import("@/live/shared/operations/page");
  const requests: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async url => {
    requests.push(new URL(String(url), "http://local").searchParams);
    return Response.json({items: [{id:"r",status:"pending"}], next_cursor:"r"});
  }));
  const app = createRouter({
    routeTree:createRootRoute({validateSearch: s => s, component: () => <OperationsPage module="reviews"/>}),
    history:createMemoryHistory({initialEntries:["/"]}),
  });
  await act(async () => root.render(<RouterProvider router={app}/>));
  await tick();
  expect(requests.at(-1)?.get("status")).toBe("pending");
  await click("下一页"); await tick();
  expect(requests.at(-1)?.get("cursor")).toBe("r");
  async function openFilter(label:string) {
    const button = host.querySelector<HTMLButtonElement>('button[aria-label^="筛选' + label + '，"]')!;
    const open = host.querySelector<HTMLButtonElement>('th button[aria-expanded="true"]');
    if (open && open !== button) { await act(async () => open.click()); await tick(); }
    if (button.getAttribute("aria-expanded") !== "true") await act(async () => button.click());
    await tick();
  }
  async function select(label:string) {
    const box = [...document.querySelectorAll("label")].find(el => el.textContent === label)!.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    await act(async () => box.click()); await tick();
  }
  await openFilter("状态"); await select("通过");
  expect(requests.at(-1)?.get("statuses")).toBe("approved,pending");
  expect(requests.at(-1)?.has("cursor")).toBe(false);
  expect(host.querySelector('th[aria-sort]')).toBeNull();
  await openFilter("申请可见范围"); await select("链接可见");
  expect(requests.at(-1)?.get("visibilities")).toBe("unlisted");
  expect(requests.at(-1)?.get("statuses")).toBe("approved,pending");
  await openFilter("状态");
  await click("清除筛选"); await tick();
  expect(requests.at(-1)?.get("statuses")).toBe("all");
  expect(requests.at(-1)?.get("visibilities")).toBe("unlisted");
});

test("已发布作品大小按服务端字节数排序，分级多选保留排序并重置游标", async () => {
  const {createRootRoute,createRouter} = await import("@tanstack/react-router");
  const {OperationsPage} = await import("@/live/shared/operations/page");
  const requests: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async url => {
    requests.push(new URL(String(url),"http://local").searchParams);
    return Response.json({items:[{id:"p",age_rating:"general"}],next_cursor:"another"});
  }));
  const app=createRouter({routeTree:createRootRoute({validateSearch:s=>s,component:()=> <OperationsPage module="publications"/>}),
    history:createMemoryHistory({initialEntries:["/"]})});
  await act(async()=>root.render(<RouterProvider router={app}/>)); await tick();
  expect([...host.querySelectorAll("th")].some(el=>el.textContent?.includes("附件大小"))).toBe(false);
  await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="编辑列"]')!.click());
  const assetColumn = [...document.querySelectorAll('[aria-label="编辑列"] label')].find(el=>el.textContent === "附件大小")!;
  await act(async()=>assetColumn.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="编辑列"]')!.click());
  const header=[...host.querySelectorAll("th")].find(el=>el.textContent?.includes("附件大小"));
  await act(async()=>header!.querySelector("button")!.click()); await tick();
  expect(requests.at(-1)?.get("sort")).toBe("referenced_asset_bytes:asc");
  await click("下一页"); await tick();
  expect(requests.at(-1)?.get("cursor")).toBe("another");
  const button=host.querySelector<HTMLButtonElement>('button[aria-label^="筛选"][aria-label*="分级"]')!;
  await act(async()=>button.click()); await tick();
  for(const label of ["适龄","成人"]) {
    const box=[...document.querySelectorAll("label")].find(el=>el.textContent===label)!.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    await act(async()=>box.click()); await tick();
  }
  expect(requests.at(-1)?.get("filter_age_rating")?.split(",").sort()).toEqual(["adult","general"]);
  expect(requests.at(-1)?.get("sort")).toBe("referenced_asset_bytes:asc");
  expect(requests.at(-1)?.has("cursor")).toBe(false);
});

test("模型渠道和结算状态可组合多选，空结果仍可从表头恢复", async () => {
  const {createRootRoute,createRouter}=await import("@tanstack/react-router");
  const {ModelUsagePage}=await import("@/live/domains/billing/model-usage");
  const reads:URL[]=[];
  vi.stubGlobal("fetch",vi.fn(async url=>{
    reads.push(new URL(String(url),"http://local"));
    return Response.json({items:[],next_cursor:null});
  }));
  const app=createRouter({routeTree:createRootRoute({validateSearch:s=>s,component:()=> <ModelUsagePage billing/>}),
    history:createMemoryHistory({initialEntries:["/"]})});
  await act(async()=>root.render(<RouterProvider router={app}/>));await tick();
  async function open(label:string) {
    const current=host.querySelector<HTMLButtonElement>('th button[aria-expanded="true"]');
    if(current) { await act(async()=>current.click()); await tick(); }
    const button=host.querySelector<HTMLButtonElement>('button[aria-label^="筛选'+label+'，"]')!;
    await act(async()=>button.click());await tick();
  }
  async function select(label:string) {
    const input=[...document.querySelectorAll("label")].find(el=>el.textContent===label)!.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    await act(async()=>input.click());await tick();
  }
  await open("接入渠道");await select("阿里云百炼");await select("阿里灵芯");
  await open("结算状态");await select("已结算");await select("已释放");
  const active=reads.at(-1)!.searchParams;
  expect(active.get("channel")?.split(",").sort()).toEqual(["lingxin","qwen"]);
  expect(active.get("status")?.split(",").sort()).toEqual(["released","settled"]);
  await click("清除筛选");await tick();
  expect(reads.at(-1)!.searchParams.has("status")).toBe(false);
  expect(reads.at(-1)!.searchParams.has("channel")).toBe(true);
});

test("客户账号直接从指定页读取，返回上一页和改变排序使用正确的页码", async () => {
  const {createRootRoute,createRouter}=await import("@tanstack/react-router");
  const {OperationsPage}=await import("@/live/shared/operations/page");
  const reads:URLSearchParams[]=[];
  vi.stubGlobal("fetch",vi.fn(async url=>{
    const params=new URL(String(url),"http://local").searchParams;
    reads.push(params);
    return Response.json({total:452,page:Number(params.get("page")),items:[{id:"customer",display:{name:"客户"}}],next_cursor:"older"});
  }));
  const app=createRouter({routeTree:createRootRoute({validateSearch:s=>s,component:()=> <OperationsPage module="accounts"/>}),
    history:createMemoryHistory({initialEntries:["/?page=46&limit=10"]})});
  await act(async()=>root.render(<RouterProvider router={app}/>));await tick();
  expect(reads.at(-1)?.get("page")).toBe("46");
  expect(reads.every(q=>!q.has("cursor"))).toBe(true);
  expect(host.querySelector("tbody tr")?.textContent).toContain("451");
  await click("上一页");await tick();
  expect(reads.at(-1)?.get("page")).toBe("45");
  const choose=host.querySelector('[role="combobox"][aria-label="选择页码"]')!;
  await chooseSelect(choose, "17"); await tick();
  expect(reads.at(-1)?.get("page")).toBe("17");
  expect(reads.at(-1)?.has("cursor")).toBe(false);
  const th=[...host.querySelectorAll("th")].find(h=>h.textContent?.includes("已用数据大小"))!;
  await act(async()=>th.querySelector("button")!.click());await tick();
  expect(reads.at(-1)?.get("page")).toBe("1");
  expect(reads.at(-1)?.get("sort")).toBe("used_data_bytes:asc");
});

test("调用账单按用户显示名排序，搜索和筛选从首页查询并保留排序", async () => {
  const { createRootRoute, createRouter } = await import("@tanstack/react-router");
  const { ModelUsagePage } = await import("@/live/domains/billing/model-usage");
  const requests: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async url => {
    requests.push(new URL(String(url), "http://local").searchParams);
    return Response.json({items:[], next_cursor:"following"});
  }));
  const app = createRouter({routeTree:createRootRoute({validateSearch:s => s, component:() => <ModelUsagePage billing />}),
    history:createMemoryHistory({initialEntries:["/?channel=qwen"]})});
  await act(async () => root.render(<RouterProvider router={app} />)); await tick();
  for (const [label, key] of [["请求编号","request_id"],["请求时间","created_at"],["用户","user_name"]]) {
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="' + label + '：升序排列"]')!;
    await act(async () => button.click()); await tick();
    expect(requests.at(-1)?.get("sort")).toBe(key + ":asc");
  }
  const heading = (label: string) => [...host.querySelectorAll("th")].find(th => th.textContent === label);
  expect(heading("预留")).toBeUndefined();
  await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="编辑列"]')!.click());
  const reservedColumn = [...document.querySelectorAll('[aria-label="编辑列"] label')].find(el=>el.textContent === "预留")!;
  await act(async()=>reservedColumn.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="编辑列"]')!.click());
  expect(heading("预留")).toBeTruthy();
  expect(heading("输入")).toBeUndefined();
  await click("Token"); await tick();
  expect(new URLSearchParams(app.state.location.searchStr).get("metric")).toBe("tokens");
  expect(heading("预留")).toBeUndefined();
  expect(heading("输入")).toBeTruthy();
  expect(requests.at(-1)?.get("sort")).toBe("user_name:asc");
  await act(async () => heading("输入")!.querySelector("button")!.click()); await tick();
  expect(requests.at(-1)?.get("sort")).toBe("prompt_tokens:asc");
  await click("下一页"); await tick();
  await click("积分"); await tick();
  expect(requests.at(-1)?.has("sort")).toBe(false);
  expect(requests.at(-1)?.has("cursor")).toBe(false);
  expect(requests.at(-1)?.get("channel")).toBe("qwen");
  await act(async () => heading("用户")!.querySelector("button")!.click()); await tick();
  await click("下一页"); await tick();
  expect(requests.at(-1)?.get("cursor")).toBe("following");
  const form = host.querySelector<HTMLFormElement>('form[aria-label="账单搜索和筛选"]')!;
  const search = form.querySelector<HTMLInputElement>('[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, " R-123 ");
    search.dispatchEvent(new Event("input", { bubbles:true }));
  });
  for (const condition of ["请求日期", "用户显示名"]) {
    const trigger = [...form.querySelectorAll("button")].find(button => button.textContent === "添加条件")!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === condition)!.click());
  }
  const preset = form.querySelector<HTMLSelectElement>('select[aria-label="请求日期（北京时间）快捷范围"]')!;
  await act(async () => { preset.value = "last7"; preset.dispatchEvent(new Event("change", { bubbles: true })); });
  const name = [...form.querySelectorAll("label")].find(label => label.textContent === "用户显示名")!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, " 小李 ");
    name.dispatchEvent(new Event("input", { bubbles:true }));
  });
  expect(requests.at(-1)?.has("request_id")).toBe(false);
  expect(form.querySelector("ul")?.textContent).not.toContain("R-123");
  await act(async () => form.requestSubmit()); await tick();
  const result = requests.at(-1)!;
  expect(result.get("user_name")).toBe("小李");
  expect(result.get("request_id")).toBe("R-123");
  expect(result.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(result.get("channel")).toBe("qwen");
  expect(result.has("cursor")).toBe(false);
  const chip = form.querySelector<HTMLButtonElement>('[aria-label="移除请求编号 · R-123"]')!;
  await act(async () => chip.click()); await tick();
  expect(requests.at(-1)?.has("request_id")).toBe(false);
  expect(requests.at(-1)?.has("date_from")).toBe(true);
  await click("重置"); await tick();
  expect(Object.fromEntries(requests.at(-1)!)).toEqual({limit:"10", sort:"user_name:asc"});
});

test("绑定手机号畸形发码结果保留原请求，429按服务端冷却等待", async () => {
  // Crossing a millisecond between deadline and display updates must not add a second.
  let clock = Date.now();
  const now = vi.spyOn(Date, "now").mockImplementation(() => clock++);
  try {
    const sent: Record<string,unknown>[]=[];
    vi.stubGlobal('fetch',vi.fn(async (_url:string,init:RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      if(sent.length===1)return Response.json({retry_after:60});
      return Response.json({error:{message:'频控'}},{status:429,headers:{'Retry-After':'23'}});
    }));
    const close=vi.fn();
    await act(async () => root.render(<BindPhone token="ams-test" user={{id:'dealer',revision:2}} close={close} saved={vi.fn()}/>));
    await fillBoundInput('input[type=tel]','13900000000');await click('获取验证码');
    await click('取消');expect(close).not.toHaveBeenCalled();
    await click('核实同一发送请求');expect(sent[1]).toEqual(sent[0]);
    expect(document.body.textContent).toContain('23 秒后重发');
    expect([...document.querySelectorAll('button')].find(b=>b.textContent==='23 秒后重发')!.disabled).toBe(true);
  } finally { now.mockRestore(); }
});

test("绑定手机号会话超过五分钟时在原流程重新认证并保留验证码", async () => {
  let sends=0, confirms=0;
  const fetcher=vi.fn(async (url:string,init:RequestInit) => {
    if(url.endsWith('/phone/challenges')) {
      sends++;
      if(sends===1)return Response.json({error:{code:'reauth_required',message:'请重新认证后再操作。'}},{status:403});
      return Response.json({challenge_id:'original-proof',retry_after:60,delivery:'sent'});
    }
    if(url.endsWith('/phone/confirm')) {
      confirms++;
      expect(JSON.parse(String(init.body))).toMatchObject({challenge_id:'original-proof',code:'000123'});
      if(confirms===1)return Response.json({error:{code:'reauth_required',message:'请重新认证后再操作。'}},{status:403});
      return Response.json({phone_verified:true});
    }
    expect(url).toBe('/api/v1/admin-auth/reauth');
    expect(JSON.parse(String(init.body))).toEqual({password:'current-password'});
    return Response.json({ok:true});
  });
  const saved=vi.fn();vi.stubGlobal('fetch',fetcher);
  await act(async () => root.render(<BindPhone token="ams-test" user={{id:'dealer',revision:2}} close={vi.fn()} saved={saved}/>));
  await fillBoundInput('input[type=tel]','13900000000');await click('获取验证码');
  expect(document.body.textContent).toContain('当前管理会话需要重新验证身份');
  await fillBoundInput('input[type=password]','current-password');await click('验证身份');
  expect(document.querySelector<HTMLInputElement>('input[type=tel]')!.value).toBe('13900000000');
  await click('获取验证码');await fillBoundInput('input[autocomplete=one-time-code]','000123');await click('确认绑定');
  await fillBoundInput('input[type=password]','current-password');await click('验证身份');
  expect(document.querySelector<HTMLInputElement>('input[autocomplete=one-time-code]')!.value).toBe('000123');
  await click('确认绑定');expect(saved).toHaveBeenCalledOnce();
  expect(sends).toBe(2);expect(confirms).toBe(2);
});

test("绑定手机号普通权限403不会显示重新认证入口", async () => {
  vi.stubGlobal('fetch',vi.fn(async () => Response.json({error:{code:'permission_denied',message:'没有权限执行此操作。'}},{status:403})));
  await act(async () => root.render(<BindPhone token="ams-test" user={{id:'dealer',revision:2}} close={vi.fn()} saved={vi.fn()}/>));
  await fillBoundInput('input[type=tel]','13900000000');await click('获取验证码');
  expect(document.body.textContent).toContain('没有权限执行此操作');
  expect(document.querySelector('input[type=password]')).toBeNull();
});

test("绑定结果未知后继续同一请求遇到重新认证仍保持关闭和字段保护", async () => {
  let confirms=0, status=0;
  vi.stubGlobal('fetch',vi.fn(async (url:string) => {
    if(url.endsWith('/phone/challenges'))return Response.json({challenge_id:'proof',retry_after:60,delivery:'sent'});
    if(url.endsWith('/phone/confirm')) {
      confirms++;
      if(confirms===1)throw new Error('response lost');
      return Response.json({error:{code:'reauth_required',message:'请重新认证后再操作。'}},{status:403});
    }
    if(url.endsWith('/phone/confirm/proof'))return Response.json({bound:++status>1,expired:false});
    expect(url).toBe('/api/v1/admin-auth/reauth');return Response.json({ok:true});
  }));
  const close=vi.fn(),saved=vi.fn();
  await act(async () => root.render(<BindPhone token="ams-test" user={{id:'dealer',revision:2}} close={close} saved={saved}/>));
  await fillBoundInput('input[type=tel]','13900000000');await click('获取验证码');
  await fillBoundInput('input[autocomplete=one-time-code]','000123');await click('确认绑定');
  await click('核实绑定结果');await click('继续同一绑定请求');
  await click('取消');expect(close).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLInputElement>('input[type=tel]')!.disabled || document.querySelector<HTMLInputElement>('input[type=tel]')!.closest('fieldset')!.disabled).toBe(true);
  await fillBoundInput('input[type=password]','current-password');await click('验证身份');
  await click('取消');expect(close).not.toHaveBeenCalled();
  await click('核实绑定结果');expect(saved).toHaveBeenCalledOnce();
});

test("发码结果未知后遇重新认证仍保留原请求和关闭限制", async () => {
  const sent:Record<string,unknown>[]=[];
  vi.stubGlobal('fetch',vi.fn(async (url:string,init:RequestInit) => {
    if(url.endsWith('/reauth'))return Response.json({ok:true});
    sent.push(JSON.parse(String(init.body)));
    if(sent.length===1)throw new Error('response lost');
    if(sent.length===2)return Response.json({error:{code:'reauth_required',message:'请重新认证后再操作。'}},{status:403});
    return Response.json({challenge_id:'original',retry_after:0,delivery:'sent'});
  }));
  const close=vi.fn();
  await act(async () => root.render(<BindPhone token="ams-test" user={{id:'dealer',revision:2}} close={close} saved={vi.fn()}/>));
  await fillBoundInput('input[type=tel]','13900000000');await click('获取验证码');await click('核实同一发送请求');
  await click('取消');expect(close).not.toHaveBeenCalled();
  await fillBoundInput('input[type=password]','current-password');await click('验证身份');
  await click('核实同一发送请求');expect(sent[1]).toEqual(sent[0]);expect(sent[2]).toEqual(sent[0]);
});
