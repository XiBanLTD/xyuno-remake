import "./ui-controls";
// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UserSummaryPane } from "@/live/user-summaries";
import { accountKind } from "@/live/accounts-page";

vi.mock("@tanstack/react-router", async importOriginal => ({ ...await importOriginal<typeof import("@tanstack/react-router")>(),
  Link: ({ search, children }: { search: Record<string, string>; children: React.ReactNode }) =>
    <a href={"/accounts?" + new URLSearchParams(search)}>{children}</a> }));
vi.mock("@/live/session", () => ({ useAdmin: () => ({ token: "ams-test", profile: {}, loginMethod: "", setProfile() {}, logout() {}, passwordSaved() {} }) }));

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const button = (label: string) => {
  const node = [...document.querySelectorAll("button")].find(b => b.textContent === label);
  expect(node, label).toBeDefined(); return node!;
};
const click = (node: HTMLElement) => act(async () => node.click());
const type = (node: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
});
const user = (id: string, extra: Record<string, unknown> = {}) => ({ account_id: id, tenant_id: "shop", display_name: "名-" + id, status: "active",
  registration_source: "invitation", created_at: "2026-11-01T00:00:00Z", last_login_at: "2026-11-25T00:00:00Z", synced_at: "2026-11-25T01:00:00Z",
  sync_state: "synced", sync_error: null, ...extra });

test("customers open on the local copy; record links and the live tab keep their live list", () => {
  expect(accountKind({})).toBe("summary");
  expect(accountKind({ q: "x", cursor: "c" })).toBe("summary");
  expect(accountKind({ record: "acc" })).toBe("live");
  expect(accountKind({ account_type: "live" })).toBe("live");
  expect(accountKind({ account_type: "admin", record: "x" })).toBe("admin");
});

test("listing, searching, paging and opening a user only call the local API and never the Client", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    const parsed = new URL(url, "http://local");
    if (parsed.pathname.endsWith("/user-summaries/u1"))
      return Response.json({ code: "ok", message: "成功", data: { ...user("u1"), detail: { id: "u1", tenant_id: "shop", display: { name: "名-u1", bio: "简介" },
        email: "u1@example.test", online_ms: 62000, product_status: "active", registration_source: "invitation", created_at: "2026-11-01T00:00:00Z", days: [], actions: [] } } });
    const first = !parsed.searchParams.get("cursor");
    return Response.json({ code: "ok", message: "成功", data: { items: parsed.searchParams.get("q") === "无" ? [] :
      first ? [user("u1"), user("u2", { sync_state: "failed", sync_error: "x" })] : [user("u3", { sync_state: "pending", synced_at: null })],
      next_cursor: first && !parsed.searchParams.get("q") ? "c1" : null, mode: "local" } });
  }));
  await act(async () => root.render(<UserSummaryPane />));
  expect(host.textContent).toContain("名-u1");
  expect(host.textContent).toContain("同步失败");
  expect(host.textContent).toContain("不会实时访问 Client");
  await click(button("下一页"));
  expect(urls.at(-1)).toContain("cursor=c1");
  expect(host.textContent).toContain("名-u3");expect(host.textContent).toContain("同步中");
  await click(button("上一页"));
  await type(document.querySelector<HTMLInputElement>('input[aria-label="搜索"]')!, "无");
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(urls.at(-1)).toContain("q=%E6%97%A0");
  expect(host.textContent).toContain("没有符合条件的用户");
  await click(button("重置筛选"));
  await click(button("名-u1"));
  await act(async () => {});
  expect(document.body.textContent).toContain("数据同步于");
  expect(document.body.textContent).toContain("u1@example.test");
  // The local profile has no SK or credit panels, which would read the Client when opened.
  expect(document.body.textContent).not.toContain("下发 SK");
  expect(document.body.textContent).toContain("前往实时账号");
  expect(urls.every(url => url.startsWith("/admin/v1/product/user-summaries"))).toBe(true);
});

test("a user whose full data has not arrived yet shows the summary and says it is syncing", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json({ code: "ok", message: "成功", data: url.includes("/user-summaries/u9")
    ? { ...user("u9", { sync_state: "pending", synced_at: null }), detail: null }
    : { items: [user("u9", { sync_state: "pending", synced_at: null })], next_cursor: null } })));
  await act(async () => root.render(<UserSummaryPane />));
  await click(button("名-u9"));
  await act(async () => {});
  expect(document.body.textContent).toContain("完整资料正在同步");
  expect(document.body.textContent).toContain("所属租户");
});
