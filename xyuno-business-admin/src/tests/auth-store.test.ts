// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createAuthStore } from "@/live/auth-store";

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
  expect(auth.store.getState()).toMatchObject({ phase: "checking", profile: {} });
  expect(fetcher.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    ["/api/admin-auth/me", "POST"], ["/api/admin-auth/me", "GET"], ["/admin/v1/product/overview", "GET"],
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
  expect(auth.store.getState()).toMatchObject({ phase: "retry-access", profile: {} });
  await auth.retry();
  expect(auth.store.getState().phase).toBe("retry-access");
  await auth.retry();
  expect(auth.store.getState().phase).toBe("active");
  expect(home).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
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
  expect(auth.store.getState().phase).toBe("retry-restore");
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
  expect(window.sessionStorage.getItem("xyuno:business:logout-pending")).not.toContain("ams-example");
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
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe("/api/admin-auth/logout");
  expect(auth.store.getState().phase).toBe("guest");
});

test("恢复等待退出指纹期间会话失效，迟到的相同指纹不会恢复旧账号", async () => {
  window.sessionStorage.setItem("xyuno:business:logout-pending", "ab");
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
