// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DataAccessPage } from "../live/data-access";
let role = "superadmin";
vi.mock("../live/session", () => ({ useAdmin: () => ({ token: "t", profile: { id: "root", role } }) }));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host); role = "superadmin";
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const input = () => host.querySelector<HTMLInputElement>('input[aria-label="同步间隔（分钟）"]')!;
const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
async function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(input(), value); input().dispatchEvent(new Event("input", { bubbles: true })); });
}
test("superadmin saves a valid interval with the current revision and reloads after a conflict", async () => {
  let stored: Record<string, unknown> = { stats_interval_minutes: 15, revision: 2, updated_by: null, updated_at: "2026-11-25T08:00:00Z" };
  const patches: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === "PATCH") {
      const body = JSON.parse(String(init.body)); patches.push(body);
      if (body.revision !== stored.revision) return Response.json({ error: { code: "revision_conflict", message: "冲突" } }, { status: 409 });
      stored = { ...stored, stats_interval_minutes: body.stats_interval_minutes, revision: Number(stored.revision) + 1, updated_by: "root" };
    }
    return Response.json(stored);
  }));
  await act(async () => root.render(<DataAccessPage />)); await tick();
  expect(input().value).toBe("15");
  expect(button("保存").disabled).toBe(true);
  await type("0");
  expect(host.textContent).toContain("请输入 1 至 1440 之间的整数");
  expect(button("保存").disabled).toBe(true);
  await type("30");
  await act(async () => button("保存").click()); await tick();
  expect(patches).toEqual([{ stats_interval_minutes: 30, revision: 2 }]);
  expect(host.textContent).toContain("已保存");
  expect(host.textContent).toContain("root");
  // Another operator changes it meanwhile: the page reports the conflict and reloads the latest value.
  stored = { ...stored, stats_interval_minutes: 60, revision: 9 };
  await type("45");
  await act(async () => button("保存").click()); await tick(); await tick();
  expect(host.textContent).toContain("设置已被其他管理员修改");
  expect(input().value).toBe("60");
});
test("other roles see that the page is reserved for superadmins and nothing is requested", async () => {
  role = "dealer";
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<DataAccessPage />)); await tick();
  expect(host.textContent).toContain("只有超级管理员可以查看和修改数据接入设置");
  expect(fetcher).not.toHaveBeenCalled();
});
test("sync status lists each Client data stream with its health in Chinese", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(String(url).endsWith("/status") ? { checked_at: "2026-11-26T02:00:00Z", streams: [
    { stream: "account.stats", state: "healthy", acked_through_occurred_at: "2026-11-26T01:59:00Z", pending: 0, blocked: 0, received_at: "2026-11-26T01:59:30Z", client_node: "client-01" },
    { stream: "auth.login.succeeded", state: "blocked", acked_through_occurred_at: null, pending: 4, blocked: 1, received_at: "2026-11-26T01:59:30Z", client_node: null },
  ] } : { stats_interval_minutes: 15, revision: 0, updated_by: null, updated_at: "2026-11-26T00:00:00Z" })));
  await act(async () => root.render(<DataAccessPage />)); await tick();
  const table = host.querySelector('[aria-label="同步状态"]')!;
  const cells = [...table.querySelectorAll("tbody tr")].map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent));
  expect(cells[0].slice(0, 2)).toEqual(["account.stats", "正常"]);
  expect(cells[0][5]).toBe("client-01");
  expect(cells[1].slice(1, 4)).toEqual(["阻塞", "—", "4（1）"]);
});
