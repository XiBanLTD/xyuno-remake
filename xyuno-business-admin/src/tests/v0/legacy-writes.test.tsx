// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createRootRoute, createRoute, createRouter, createMemoryHistory, RouterProvider, type AnyRouter } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { adminTargets, selectAdminTarget } from "@/live/infra/target";
import { legacyWriteSpec, LegacyWriteActions } from "@/live/compat/v0/legacy-write-actions";
import { ActionDialog } from "../../live/shared/action-dialog";
import { isLegacyAllowedRequest } from "@/live/compat/v0/legacy-routes";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "isolated-v0-token", profile: { role: "admin" } }) }));
let host: HTMLDivElement, root: Root, router: AnyRouter;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  selectAdminTarget({ ...adminTargets[0], configured: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); selectAdminTarget(adminTargets[1]); vi.unstubAllGlobals(); });
const buttons = () => [...document.querySelectorAll("button")];
const button = (text: string) => buttons().find(item => item.textContent?.trim() === text)!;
const click = async (text: string) => { await act(async () => button(text).click()); };
const tick = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
async function mount(action: "backfill" | "suspend" | "activate" | "review", row = { id: "legacy_1", product_status: "active", status: "pending" }) {
  function Page() { const [open, setOpen] = useState(true); return open ? <ActionDialog spec={legacyWriteSpec(action, row)} onClose={() => setOpen(false)} onSaved={() => setOpen(false)} /> : <p>已关闭</p>; }
  const route = createRootRoute({ component: Page });
  const index = createRoute({ getParentRoute: () => route, path: "/", component: () => null });
  const other = createRoute({ getParentRoute: () => route, path: "/sign-out", component: () => <p>退出页</p> });
  router = createRouter({ routeTree: route.addChildren([index, other]), history: createMemoryHistory({ initialEntries: ["/"] }) });
  await act(async () => root.render(<RouterProvider router={router} />)); await tick();
}
async function change(value: string, selector = "input") {
  const element = document.querySelector(selector) as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(selector === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); });
}
test("old request allowlist is exact; writes never admit old/new adjacent operations", () => {
  expect(isLegacyAllowedRequest("PATCH", "product/accounts/old_1")).toBe(true);
  expect(isLegacyAllowedRequest("POST", "product/reviews/old_1/decision")).toBe(true);
  expect(isLegacyAllowedRequest("POST", "product/accounts/batch-suspend")).toBe(true);
  for (const [method, path] of [["PATCH", "product/accounts/create"], ["PATCH", "product/accounts/export"], ["PATCH", "product/accounts/batch-suspend"], ["POST", "product/accounts/batch-suspend?x=1"], ["POST", "product/accounts/batch-suspend/old_1"], ["DELETE", "product/accounts/old_1"], ["POST", "product/work-orders/ensure-review"], ["POST", "product/reviews/a/decision?x=1"], ["PATCH", "product/accounts/a%2fb"], ["PATCH", "product/accounts/a\\b"]]) expect(isLegacyAllowedRequest(method, path)).toBe(false);
});
test("old form contracts retain expected status and old age grading without inventing revision/profile support", () => {
  const row = { id: "a", product_status: "active" };
  expect(legacyWriteSpec("suspend", row).body({ reason: " 暂停测试 " })).toEqual({ status: "suspended", expected_status: "active", reason: "暂停测试" });
  expect(legacyWriteSpec("backfill", row).body({ xiaohongshu_id: " User_A " })).toEqual({ xiaohongshu_id: "user_a" });
  const spec = legacyWriteSpec("review", row);
  expect(spec.path).toBe("product/reviews/a/decision");
  expect(spec.body({ status: "approved", reason: "", age_rating: "adult" })).toEqual({ status: "approved", reason: "", age_rating: "adult" });
  expect(spec.fields.find(field => field.key === "age_rating")?.options?.map(([value]) => value)).toEqual(["general", "adult", "unrated"]);
});
test("backfill dirty close can continue, abandon, or restore original submitted value", async () => {
  await mount("backfill"); await change("User_ABC"); await click("取消");
  expect(document.body.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
  await click("继续编辑"); expect((document.querySelector("input") as HTMLInputElement).value).toBe("User_ABC");
  await change(""); await click("取消"); expect(document.querySelector("[role=dialog]")).toBeNull();
});
test("unknown v0 writes block close and version-exit route; replay keeps original target, body and key", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { requests.push({ url, init }); if (requests.length === 1) throw Error("lost"); return Response.json({ id: "legacy_1", product_status: "suspended" }); }));
  await mount("suspend"); await change("隔离停用", "textarea"); await click("提交"); await click("确认执行"); await tick();
  expect(document.body.textContent).toContain("请求结果尚未确认");
  expect(button("取消").disabled).toBe(true);
  await act(async () => { void router.navigate({ to: "/sign-out" }); }); await tick();
  expect(router.state.location.pathname).toBe("/");
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector("[role=dialog]")).toBeTruthy();
  await click("重试原请求"); await tick();
  expect(requests).toHaveLength(2);
  expect(requests[0].url).toBe("/business-targets/v0/product/accounts/legacy_1");
  expect(requests[1].url).toBe(requests[0].url);
  expect(requests[1].init.headers).toEqual(requests[0].init.headers); expect(requests[1].init.body).toBe(requests[0].init.body); expect(document.querySelector("[role=dialog]")).toBeNull();
});
test.each(["status_conflict", "already_decided", "idempotency_conflict"])("409 %s never resubmits stale state; cancel and refreshed reopen generate a new operation key", async code => {
  const requests: RequestInit[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => { requests.push(init); return Response.json({ error: { code, message: "状态已变化" } }, { status: 409 }); }));
  await mount("activate", { id: "legacy_1", product_status: "suspended", status: "pending" }); await click("提交"); await click("确认执行"); await tick();
  expect(document.body.textContent).toContain("刷新并核对最新记录"); expect(button("确认执行").disabled).toBe(true);
  await click("确认执行"); expect(requests).toHaveLength(1); await click("取消");
  await act(async () => root.unmount()); root = createRoot(host);
  await mount("activate", { id: "legacy_1", product_status: "suspended", status: "pending" }); await click("提交"); await click("确认执行");
  expect(requests).toHaveLength(2);
  expect((requests[0].headers as Record<string, string>)["Idempotency-Key"]).not.toBe((requests[1].headers as Record<string, string>)["Idempotency-Key"]);
});
test("restricted accounts and completed reviews expose no write action", async () => {
  await act(async () => root.render(<><LegacyWriteActions module="accounts" row={{ id: "a", product_status: "active" }} profile={{ role: "admin", access: "review_tickets" }} onSaved={() => {}} /><LegacyWriteActions module="reviews" row={{ id: "r", status: "approved" }} profile={{ role: "admin" }} onSaved={() => {}} /></>));
  expect(buttons()).toHaveLength(0);
});
