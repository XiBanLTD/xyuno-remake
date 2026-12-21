// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getActiveTarget } from "@/live/infra/target";
import { createAuthStore } from "@/live/auth/auth-store";

const issued = (token = "ams-example") => Response.json({ session_token: token, expires_at: new Date(Date.now() + 60_000).toISOString() });
const me = () => Response.json({ principal: { id: "reviewer" }, profile: { name: "运营" }, login_method: "password" });
const ok = () => Response.json({});
const guest = () => Response.json({ session_token: null });
const failed = (status: number) => Response.json({ error: { message: "拒绝" } }, { status });

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

test("同时启动仅恢复一次；后端校验通过前不挂载受保护页面，恢复不跳首页", async () => {
  const home = vi.fn();
  let finish!: (response: Response) => void;
  const fetcher = vi.fn()
    .mockResolvedValueOnce(issued())
    .mockResolvedValueOnce(me())
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  const auth = createAuthStore(false, home);
  const first = auth.restore();
  await auth.restore();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  expect(auth.store.getState()).toMatchObject({ phase: "checking", entry: "restore", profile: {} });
  expect(fetcher.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    ["/api/v1/admin-auth/me", "POST"], ["/api/v1/admin-auth/me", "GET"], ["/api/v1/product/overview", "GET"],
  ]);
  finish(ok());
  await first;
  expect(auth.store.getState()).toMatchObject({ phase: "active", profile: { id: "reviewer", name: "运营" } });
  expect(home).not.toHaveBeenCalled();
  expect(window.sessionStorage.length).toBe(0);
});

test("运营权限拒绝和网络错误均保持锁定，显式重试复用原会话", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(issued()).mockResolvedValueOnce(me()).mockResolvedValueOnce(failed(403))
    .mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(me()).mockResolvedValueOnce(ok());
  vi.stubGlobal("fetch", fetcher);
  const home = vi.fn();
  const auth = createAuthStore(false, home);
  await auth.restore();
  expect(auth.store.getState()).toMatchObject({ phase: "retry-access", accessFailure: "permission", profile: {} });
  await auth.retry();
  expect(auth.store.getState()).toMatchObject({ phase: "retry-access", accessFailure: "service", profile: {} });
  await auth.retry();
  expect(auth.store.getState().phase).toBe("active");
  expect(home).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
});

test.each([500, 502, 503])("非 JSON 的 HTTP %s 保持会话待验证，手动重试成功后才准入", async status => {
  const fetcher = vi.fn().mockResolvedValueOnce(issued()).mockResolvedValueOnce(me())
    .mockResolvedValueOnce(new Response("proxy unavailable", { status }))
    .mockResolvedValueOnce(me()).mockResolvedValueOnce(ok());
  vi.stubGlobal("fetch", fetcher);
  const auth = createAuthStore(false);
  await auth.restore();
  expect(auth.store.getState()).toMatchObject({ phase: "retry-access", accessFailure: "service", session: { token: "ams-example" }, profile: {} });
  expect(auth.store.getState().error).toContain(`HTTP ${status}`);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await auth.retry();
  expect(auth.store.getState()).toMatchObject({ phase: "active", accessFailure: undefined });
  expect(fetcher.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
});

test("非 JSON 的 401 仍使会话失效，403 仍按权限拒绝处理", async () => {
  for (const status of [401, 403]) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(issued()).mockResolvedValueOnce(me())
      .mockResolvedValueOnce(new Response("access denied", { status })));
    const auth = createAuthStore(false);
    await auth.restore();
    expect(auth.store.getState()).toMatchObject(status === 401
      ? { phase: "guest", session: undefined, accessFailure: undefined }
      : { phase: "retry-access", accessFailure: "permission", session: { token: "ams-example" } });
  }
});

test("错误 token 的旧响应不能清除新会话；失效期间返回的准入结果不能重新激活", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(issued()).mockResolvedValueOnce(me())
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; })));
  const auth = createAuthStore(false);
  const pending = auth.restore();
  await vi.waitFor(() => expect(finish).toBeDefined());
  auth.expire("old-token");
  expect(auth.store.getState().phase).toBe("checking");
  auth.expire("ams-example");
  finish(ok());
  await pending;
  expect(auth.store.getState()).toMatchObject({ phase: "guest", session: undefined, profile: {} });
});

test("恢复已撤销的会话回登录；签发回执丢失后只核实会话，成功后到首页", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(failed(401)).mockRejectedValueOnce(new TypeError("response lost"))
    .mockResolvedValueOnce(issued()).mockResolvedValueOnce(me()).mockResolvedValueOnce(ok());
  vi.stubGlobal("fetch", fetcher);
  const home = vi.fn();
  const auth = createAuthStore(false, home);
  await auth.restore();
  expect(auth.store.getState().phase).toBe("guest");
  await auth.login("password", { username: "reviewer", password: "sample" });
  expect(auth.store.getState()).toMatchObject({phase:"retry-restore",entry:"login"});
  await auth.retry();
  expect(auth.store.getState().phase).toBe("active");
  expect(home).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/login/"))).toHaveLength(1);
  auth.passwordSaved("ams-example");
  expect(auth.store.getState()).toMatchObject({ phase: "guest", session: undefined, profile: {} });
});

test("退出回执丢失后刷新仍锁定；若服务端证实已撤销则解除锁定", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(issued()).mockResolvedValueOnce(me()).mockResolvedValueOnce(ok())
    .mockRejectedValueOnce(new TypeError("response lost")).mockResolvedValueOnce(issued()).mockResolvedValueOnce(failed(401))
    .mockResolvedValueOnce(guest());
  vi.stubGlobal("fetch", fetcher);
  const first = createAuthStore(false);
  await first.restore();
  await first.logout("ams-example");
  expect(first.store.getState()).toMatchObject({ phase: "retry-logout", profile: {} });
  const reloaded = createAuthStore(false);
  await reloaded.restore();
  expect(reloaded.store.getState().phase).toBe("retry-logout");
  expect(window.sessionStorage.getItem("xyuno:business:logout-pending:" + getActiveTarget().id)).not.toContain("ams-example");
  await reloaded.logout("ams-example");
  expect(reloaded.store.getState().phase).toBe("guest");
  expect(window.sessionStorage.length).toBe(0);
  const again = createAuthStore(false);
  await again.restore();
  expect(again.store.getState().phase).toBe("guest");
});

test("另一标签页更换账号后，旧会话退出标志不会撤销新账号", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(issued("ams-old")).mockResolvedValueOnce(me()).mockResolvedValueOnce(ok())
    .mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(issued("ams-new")).mockResolvedValueOnce(me()).mockResolvedValueOnce(ok()));
  const first = createAuthStore(false);
  await first.restore();
  await first.logout("ams-old");
  const reloaded = createAuthStore(false);
  await reloaded.restore();
  expect(reloaded.store.getState()).toMatchObject({ phase: "active", session: { token: "ams-new" } });
  expect(window.sessionStorage.length).toBe(0);
});

test("浏览器限制标签页存储时仍可登录并在服务端注销", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(guest()).mockResolvedValueOnce(issued())
    .mockResolvedValueOnce(me()).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
  vi.stubGlobal("fetch", fetcher);
  const forbidden = () => { throw new DOMException("storage blocked", "SecurityError"); };
  vi.stubGlobal("sessionStorage", { getItem: forbidden, setItem: forbidden, removeItem: forbidden });
  const auth = createAuthStore(false);
  await auth.restore();
  expect(auth.store.getState().phase).toBe("guest");
  await auth.login("password", { username: "reviewer", password: "sample" });
  await auth.logout("ams-example");
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe("/api/v1/admin-auth/logout");
  expect(auth.store.getState().phase).toBe("guest");
});

test("恢复等待退出指纹期间会话失效，迟到的相同指纹不会恢复旧账号", async () => {
  window.sessionStorage.setItem("xyuno:business:logout-pending:" + getActiveTarget().id, "ab");
  let finish!: (digest: ArrayBuffer) => void;
  const digest = vi.fn(() => new Promise<ArrayBuffer>(resolve => { finish = resolve; }));
  vi.stubGlobal("crypto", { subtle: { digest } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(issued()));
  const auth = createAuthStore(false);
  const restoration = auth.restore();
  await vi.waitFor(() => expect(digest).toHaveBeenCalledOnce());
  auth.expire("ams-example");
  finish(Uint8Array.of(0xab).buffer);
  await restoration;
  expect(auth.store.getState()).toMatchObject({ phase: "guest", session: undefined });
});

test.each(["principal", "flat"])("v1受限客服Token接受%s身份，仅验证product/session；刷新不恢复另一管理cookie", async shape => {
  const principal = { role: "admin", access: "review_tickets", id: "scoped-reviewer", tenant_id: "tenant-a" };
  const fetcher = vi.fn().mockResolvedValue(Response.json(shape === "principal" ? { code: "ok", message: "", data: { principal } } : principal));
  vi.stubGlobal("fetch", fetcher);
  const auth = createAuthStore(false); auth.store.setState({ phase: "guest" });
  const token = "mk-ops-" + "a".repeat(64); await auth.login("token", { token });
  expect(auth.store.getState()).toMatchObject({ phase: "active", session: { token }, profile: { access: "review_tickets", tenant_id: "tenant-a" } });
  expect(fetcher).toHaveBeenCalledTimes(1); expect(fetcher.mock.calls[0][0]).toBe("/api/v1/product/session");
  expect(Object.values(sessionStorage)).not.toContain(token);
  const restored = createAuthStore(false); fetcher.mockClear(); await restored.restore();
  expect(restored.store.getState().phase).toBe("guest"); expect(fetcher).not.toHaveBeenCalled();
  await auth.logout(token); expect(auth.store.getState().phase).toBe("guest"); expect(fetcher).not.toHaveBeenCalled();
});
test.each([
  { principal: { role: "superadmin", access: "review_tickets", tenant_id: "tenant-a" } },
  { principal: { role: "admin", access: "all", tenant_id: "tenant-a" } },
  { principal: { role: "admin", access: "review_tickets", tenant_id: null } },
  { principal: null, role: "admin", access: "review_tickets", tenant_id: "tenant-a" },
])("v1受限客服拒绝无效包装身份，不回退顶层权限：%j", async response => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(response)));
  const auth = createAuthStore(false); auth.store.setState({ phase: "guest" });
  await auth.login("token", { token: "mk-ops-" + "c".repeat(64) });
  expect(auth.store.getState()).toMatchObject({ phase: "retry-access", accessFailure: "permission", profile: {} });
});
test("v1受限Token不能接受扩大权限的profile，切换普通Token仍使用原管理认证", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ role: "admin", id: "bad", tenant_id: "tenant-a" }));
  vi.stubGlobal("fetch", fetcher); const auth = createAuthStore(false); auth.store.setState({ phase: "guest" });
  await auth.login("token", { token: "mk-ops-" + "b".repeat(64) });
  expect(auth.store.getState()).toMatchObject({ phase: "retry-access", accessFailure: "permission", profile: {} });
  await auth.logout(auth.store.getState().session!.token);
  fetcher.mockReset().mockResolvedValueOnce(issued()).mockResolvedValueOnce(me()).mockResolvedValueOnce(ok());
  await auth.login("token", { token: "ordinary-admin-token" });
  expect(auth.store.getState().phase).toBe("active");
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/admin-auth/login/token", "/api/v1/admin-auth/me", "/api/v1/product/overview"]);
});
