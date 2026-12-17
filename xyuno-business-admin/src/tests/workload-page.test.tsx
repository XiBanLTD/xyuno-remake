import "./ui-controls";
// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkloadPage } from "@/live/domains/workload/page";
const state = vi.hoisted(() => ({ query: {} as Record<string, string>, patch: vi.fn(), error: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: state.error, dismiss: state.dismiss } }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "t", profile: {} }) }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => [state.query, state.patch] }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => undefined,
  Link: ({ children, search, params, ...props }: { children: ReactNode; search: Record<string, string>; params: { module: string } }) =>
    <a {...props} href={"/" + params.module + "?" + new URLSearchParams(search)}>{children}</a>,
}));
const directory: Record<string, object> = {
  a: { id: "a", name: "张晓雯", username: "zhangxw", role: "admin", tenant_id: "shop", disabled: false },
  b: { id: "b", name: "李明远", username: "limy", role: "admin", tenant_id: "shop", disabled: true },
  c: { id: "c", name: "黄若溪", username: "huangrx", role: "admin", tenant_id: "shop", disabled: false },
};
vi.mock("@/live/domains/accounts/admin-accounts-api", () => ({
  accountsRequest: vi.fn(async (_token: string, path: string) => {
    const id = decodeURIComponent(path.slice(1));
    if (id === "c") throw new Error("directory down");
    return directory[id];
  }),
}));
const days = ["2026-11-19", "2026-11-20", "2026-11-21"];
const daily = (values: number[]) => days.map((day, i) => ({ day, handled: values[i], decided: values[i], active_seconds: values[i] * 600, holding_end: 0 }));
const conclusions = { approved: 3, rejected: 1, upheld: 0, dismissed: 0 };
const person = (admin_id: string, values: number[], extra: object = {}) => ({
  admin_id, handled: values.reduce((a, b) => a + b, 0), decided: values.reduce((a, b) => a + b, 0), active_seconds: 1200, holding: 0, exception: 0,
  check_issues: 2, transferred_in: 0, transferred_out: 0, oldest_holding_since: null, duration_median_seconds: 600, duration_p90_seconds: 1200,
  conclusions, daily: daily(values), ...extra,
});
const workload = (handled: number) => ({
  range: { from: days[0], to: days[2], time_zone: "Asia/Shanghai" },
  totals: { handled, decided: handled, holding: 2, exception: 1, active_seconds: 3000, duration_median_seconds: 600, oldest_holding_since: "2026-11-20T00:00:00Z" },
  days: days.map((day, i) => ({ day, handled: 1 + i, active_seconds: 600 })),
  people: [person("a", [1, 4, 5]), person("b", [2, 0, 1], { holding: 2, oldest_holding_since: "2026-11-01T00:00:00Z" }), person("c", [0, 0, 0], { duration_median_seconds: null, active_seconds: 0, check_issues: 0, conclusions: { approved: 0, rejected: 0, upheld: 0, dismissed: 0 } })],
});
let host: HTMLDivElement, root: Root;
const calls: string[] = [];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.query = { from: days[0], to: days[2] }; state.patch.mockClear(); state.error.mockClear(); state.dismiss.mockClear(); calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    if (url.includes("/workload/a")) return Response.json({ range: {}, person: person("a", [1, 4, 5]),
      by_source: [{ day: days[1], source: "publication", handled: 4 }],
      holding: [{ id: "o1", source: "report", display_title: "举报：评论含广告", assigned_at: "2026-11-01T00:00:00Z" }],
      recent: [{ order_id: "o1", title: "举报：评论含广告", event: "decide", conclusion: "upheld", at: "2026-11-20T02:00:00Z" }] });
    return Response.json(url.includes("from=2026-11-16") ? workload(9) : workload(12));
  }));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 20)); });
const render = async () => { await act(async () => root.render(<WorkloadPage />)); await settle(); };
test("shows summary cards with the previous-period comparison and one sorted matrix row per person", async () => {
  await render();
  expect(calls.some(u => u.includes("from=2026-11-19") && u.includes("to=2026-11-21"))).toBe(true);
  expect(calls.some(u => u.includes("from=2026-11-16") && u.includes("to=2026-11-18"))).toBe(true);
  const cards = host.querySelector('[aria-label="工作量汇总"]')!.textContent!;
  expect(cards).toContain("12");
  expect(cards).toContain("较上一周期（9）");
  expect(cards).toContain("↑ 33%");
  const heads = [...host.querySelectorAll("tbody tr th")];
  // The failed directory lookup for "c" leaves its account ID visible instead of a name.
  expect(heads.map(r => r.querySelector(".truncate")!.textContent)).toEqual(["张晓雯", "李明远", "c"]);
  expect(heads[1].textContent).toContain("已停用");
  expect(heads[2].textContent).toContain("无操作");
  expect(host.textContent).not.toContain("姓名读取失败");
  expect(host.textContent).not.toContain("北京时间 ·");
  expect(state.error).toHaveBeenCalledTimes(1);
  expect(state.error.mock.calls[0][0]).toBe("部分人员姓名读取失败");
  expect(state.error.mock.calls[0][1]).toMatchObject({ id: "workload-directory", action: { label: "重试" } });
  expect(host.querySelector("tfoot")!.textContent).toContain("团队合计");
  const holding = host.querySelectorAll("tbody tr")[1].querySelectorAll("td");
  expect(holding[holding.length - 2].textContent).toContain("!");
});
test("metric switch, sorting, search and opening a person write to the URL", async () => {
  await render();
  const click = (node: Element | undefined) => act(async () => (node as HTMLElement).click());
  await click([...host.querySelectorAll("button")].find(b => b.textContent === "活跃时长（估算）"));
  expect(state.patch).toHaveBeenLastCalledWith({ metric: "active" });
  await click([...host.querySelectorAll("th button")].find(b => b.textContent?.startsWith("持有")));
  expect(state.patch).toHaveBeenLastCalledWith({ sort: "holding:desc" });
  await click(host.querySelector('button[aria-label="查看 张晓雯 的工作量明细"]')!);
  expect(state.patch).toHaveBeenLastCalledWith({ record: "a" });
  await click(host.querySelector('button[aria-label="下一周期"]')!);
  expect(state.patch).toHaveBeenLastCalledWith({ from: "2026-11-22", to: "2026-11-24", record: undefined });
});
test("compact help opens on focus or click and closes with Escape or outside interaction", async () => {
  await render();
  expect(host.textContent).not.toContain("日界线为北京时间");
  expect(host.textContent).not.toContain("按天移动日期范围");
  const team = host.querySelector<HTMLButtonElement>('[aria-label="团队合计的指标说明"]')!;
  await act(async () => team.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("最多显示 12 人");
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(team.getAttribute("aria-expanded")).toBe("false");
  const help = host.querySelector<HTMLButtonElement>('[aria-label="工作量操作与统计的指标说明"]')!;
  // A click without mouse hover also exposes the explanation on touch screens.
  await act(async () => help.click());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("日界线为北京时间");
  await settle();
  await act(async () => document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
  expect(help.getAttribute("aria-expanded")).toBe("false");
  expect(state.patch).not.toHaveBeenCalled();
});
test("person drawer loads detail with the same range and links held and recent orders", async () => {
  state.query = { from: days[0], to: days[2], record: "a" };
  await render();
  expect(calls.some(u => u.includes("/workload/a?from=2026-11-19&to=2026-11-21"))).toBe(true);
  const drawer = document.querySelector('[role="dialog"]')!;
  expect(drawer.textContent).toContain("张晓雯");
  expect(drawer.textContent).toContain("当前持有");
  const links = [...drawer.querySelectorAll("a")].map(a => a.getAttribute("href"));
  expect(links.some(href => href?.startsWith("/work-orders?record=o1&back="))).toBe(true);
  expect(drawer.textContent).toContain("举报成立");
  const close = [...drawer.querySelectorAll("button")].find(b => b.textContent === "关闭")!;
  await act(async () => close.click());
  expect(state.patch).toHaveBeenLastCalledWith({ record: undefined });
});
test("a refused or failed read shows the server message with a retry", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "permission_denied", message: "没有流程管理权限。" } }, { status: 403 })));
  await render();
  expect(state.error).toHaveBeenCalledWith("没有流程管理权限。", expect.objectContaining({action: expect.objectContaining({label: "重试", onClick: expect.any(Function)})}));
  expect(host.textContent).not.toContain("没有流程管理权限。");
  expect(host.querySelector("tbody")).toBeNull();
});
test("empty ranges explain that nobody has records or configured reviewers", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...workload(0), people: [] })));
  await render();
  expect(host.textContent).toContain("该范围内没有处理记录");
});

test("dragging an unzoomed table shifts the range by days without opening a person", async () => {
  await render();
  const table = host.querySelector('[aria-label="工作量表格，可左右拖动查看其他日期"]')!;
  const pointer = (type: string, x: number) => act(async () => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, button: 0 });
    Object.defineProperties(event, { pointerType: { value: "mouse" }, pointerId: { value: 1 } });
    table.dispatchEvent(event);
  });
  await pointer("pointerdown", 100);
  await pointer("pointermove", 212);
  await pointer("pointerup", 212);
  expect(state.patch).toHaveBeenLastCalledWith({ from: "2026-11-17", to: "2026-11-19", record: undefined });
  await act(async () => (host.querySelector("tbody tr") as HTMLElement).click());
  expect(state.patch).toHaveBeenCalledTimes(1);
  // A cancelled gesture does not navigate.
  state.patch.mockClear();
  await pointer("pointerdown", 100);
  await pointer("pointermove", 212);
  await pointer("pointercancel", 212);
  expect(state.patch).not.toHaveBeenCalled();
});

test("default range stays at seven days and keyboard panning stops at today", async () => {
  state.query = {};
  await render();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const from = new Date(today + "T00:00:00Z"); from.setUTCDate(from.getUTCDate() - 6);
  expect(calls.some(url => url.includes("from=" + from.toISOString().slice(0, 10)) && url.includes("to=" + today))).toBe(true);
  const table = host.querySelector('[aria-label="工作量表格，可左右拖动查看其他日期"]')!;
  await act(async () => table.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(state.patch).not.toHaveBeenCalled();
  await act(async () => table.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
  expect(state.patch).toHaveBeenCalledTimes(1);
  expect(state.patch.mock.calls[0][0].to).toBe(new Date(new Date(today + "T00:00:00Z").getTime() - 86400000).toISOString().slice(0, 10));
});
