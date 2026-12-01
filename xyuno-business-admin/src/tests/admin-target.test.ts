// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { adminTargets, getTargetEpoch, selectAdminTarget } from "@/live/infra/target";
import { createAuthStore } from "@/live/auth/auth-store";
import { adminRequest } from "@/live/infra/api";
import { accountsRequest } from "@/live/domains/accounts/admin-accounts-api";
import { authRequest } from "@/live/auth/admin-auth";

const v0 = { ...adminTargets[0], configured: true };
afterEach(() => { selectAdminTarget(adminTargets[1]); sessionStorage.clear(); vi.unstubAllGlobals(); });

test("v0只用session准入，受限身份无需overview且Token只在内存", async () => {
  selectAdminTarget(v0);
  const fetcher = vi.fn().mockResolvedValue(Response.json({ role: "admin", access: "review_tickets" }));
  vi.stubGlobal("fetch", fetcher);
  const auth = createAuthStore(false, undefined, v0);
  await auth.restore();
  expect(fetcher).not.toHaveBeenCalled();
  await auth.login("token", { token: "mk-ops-fixture-only" });
  expect(auth.store.getState()).toMatchObject({ phase: "active", profile: { role: "admin", access: "review_tickets", legacy_restricted: true } });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/business-targets/v0/product/session"]);
  expect(fetcher.mock.calls[0][1]).toMatchObject({ credentials: "omit", method: "GET", redirect: "error" });
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("mk-ops");
  await auth.logout("mk-ops-fixture-only");
  expect(auth.store.getState().phase).toBe("guest");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("v0拒绝新认证边界、未接入写操作与未接入读接口，不发送凭据", async () => {
  selectAdminTarget(v0);
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
  await expect(accountsRequest("same-token", "")).rejects.toMatchObject({ code: "target_directory_unsupported" });
  await expect(authRequest("me", "POST", "same-token")).rejects.toMatchObject({ code: "target_auth_unsupported" });
  await expect(adminRequest("same-token", "product/work-orders/ensure-review", "POST", {})).rejects.toMatchObject({ code: "legacy_unsupported" });
  await expect(adminRequest("same-token", "product/work-orders/id/execute", "POST", {})).rejects.toMatchObject({ code: "legacy_unsupported" });
  expect(fetcher).not.toHaveBeenCalled();
});

test("跨目标迟到401不派发认证事件，相同Token也不会影响新目标", async () => {
  selectAdminTarget(v0);
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const unauthorized = vi.fn();
  window.addEventListener("business-admin-unauthorized", unauthorized);
  const pending = adminRequest("same-token", "product/session");
  const epoch = getTargetEpoch();
  selectAdminTarget(adminTargets[1]);
  expect(getTargetEpoch()).toBeGreaterThan(epoch);
  finish(Response.json({ error: { message: "expired" } }, { status: 401 }));
  await expect(pending).rejects.toMatchObject({ code: "stale_target" });
  expect(unauthorized).not.toHaveBeenCalled();
  window.removeEventListener("business-admin-unauthorized", unauthorized);
});

test("v0未配置时不发送请求，准入仅role/access不会伪造身份", async () => {
  const unconfigured = { ...v0, configured: false }; selectAdminTarget(unconfigured);
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
  await expect(adminRequest("secret", "product/session")).rejects.toMatchObject({ code: "target_unconfigured" });
  expect(fetcher).not.toHaveBeenCalled();
  selectAdminTarget(v0);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ role: "superadmin" })));
  const auth = createAuthStore(false, undefined, v0);
  await auth.login("token", { token: "fixture-only" });
  expect(auth.store.getState().profile).not.toHaveProperty("id");
  expect(auth.store.getState().profile).not.toHaveProperty("tenant_id");
});

test("离开旧目标后销毁会话，旧定时器与退出回调不取消新目标请求", async () => {
  selectAdminTarget(v0);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ role: "admin" })));
  const old = createAuthStore(true, undefined, v0);
  await old.login("token", { token: "same-token" });
  selectAdminTarget(adminTargets[1]);
  const epoch = getTargetEpoch();
  old.dispose();
  old.expire("same-token");
  await old.logout("same-token");
  expect(getTargetEpoch()).toBe(epoch);
  expect(old.store.getState().session).toBeUndefined();
});
