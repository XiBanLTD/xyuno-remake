import { invalidateReadSnapshots } from "@xinyuzhou/admin-ui";
// @vitest-environment jsdom
import { act, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Workbench } from "../live/domains/workbench/workbench";
import { HeaderActionTarget } from "../components/layout/header-action";
import { WorkbenchProvider, MessageCenter } from "../live/domains/workbench/workbench-messages";
import { addDays, shanghaiToday } from "../live/domains/workload/model";

vi.mock("../live/auth/session", () => ({ useAdmin: () => ({token:"",profile:{name:"王审核"}}) }));
const queryStore = vi.hoisted(() => ({ value: {} as Record<string, string>, listeners: new Set<() => void>() }));
vi.mock("@tanstack/react-router", () => ({
  useSearch: () => useSyncExternalStore(listener => { queryStore.listeners.add(listener); return () => { queryStore.listeners.delete(listener); }; }, () => queryStore.value),
  useNavigate: () => (options: { search: (previous: Record<string, string>) => Record<string, string> }) => { queryStore.value = options.search(queryStore.value); queryStore.listeners.forEach(listener => listener()); },
  Link: ({ children, search, params, ...props }: { children: ReactNode; search: Record<string, string>; params: { module: string } }) =>
    <a {...props} href={params ? "/" + params.module + "?" + new URLSearchParams(search) : "/"}>{children}</a>,
}));
const notifications = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: notifications }));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  queryStore.value = {};
  invalidateReadSnapshots();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const at = "2026-11-19T01:00:00Z";
const result = {
  trend: [{day:"2026-11-19",pending:3,handled:4}],
  mine_count: 7, available_count: 2,
  mine: [{ id: "m", display_title: "待审作品", source: "publication", created_at: at }],
  available: [{ id: "a", display_title: "申请材料", source: "creator", created_at: at }],
  messages: [{ order_id: "m", title: "待审作品", event: "transferred_in", at }],
  recent: [{ order_id: "r", title: "已审举报", event: "decide", conclusion: "upheld", at }],
  yesterday: { date: "2026-11-19", claimed: 2, assigned: 0, handled: 4, reviewed: 3, approved: 1, rejected: 0, upheld: 2, dismissed: 0 },
};
test("personal queues stay distinct and link to the matching order, messages and decisions", async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(url.endsWith("/summary")
    ? { mine: { creator: 1 }, team: { creator: 3 } }
    : url.endsWith("/overview") ? { pending: { tickets: 5 } } : result)); vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  expect(host.querySelector('[aria-label="我的工单"]')?.textContent).toContain("通过时间：-");
  const trend = host.querySelector('[aria-label="我的工单趋势"]')!;
  expect(trend.textContent).not.toContain("数据明细");
  expect(trend.querySelector('[role="combobox"]')).toBeNull();
  expect(trend.querySelector('[aria-pressed="true"]')?.textContent).toBe("7天");
  const team = [...host.querySelectorAll("button")].find(button => button.textContent === "团队待办")!;
  await act(async () => team.click());
  expect(host.querySelector('a[href="/work-orders?queue=team&source=creator"]')?.textContent).toContain("3");
  expect(host.querySelector('a[href="/tickets?status=open"]')?.textContent).toContain("5");
  expect(fetcher).toHaveBeenCalledWith("/admin/v1/product/work-orders/workbench", expect.objectContaining({method: "GET"}));
  expect(host.querySelector('a[href="/work-orders?queue=mine&record=m"]')?.textContent).toContain("待审作品");
  const available = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("我可领取"))!;
  expect(available.textContent).toContain("2");
  await act(async () => available.click());
  expect(host.querySelector('a[href="/work-orders?queue=available&record=a"]')?.textContent).toContain("申请材料");
  expect(host.querySelector('a[href="/work-orders?record=m"]')).toBeNull();
  expect(host.querySelector('a[href="/work-orders?record=r"]')?.textContent).toContain("举报成立");
  const stats = host.querySelector('[aria-label="我的工单统计"]')!;
  for (const [label, search] of [
    ["待我处理", "queue=mine"], ["我可领取", "queue=available"],
    ["昨日已处理", "queue=handled&activity_date=2026-11-19"],
    ["昨日已审核", "queue=reviewed&activity_date=2026-11-19"],
  ]) expect(stats.querySelector(`a[aria-label="查看${label}工单"]`)?.getAttribute("href")).toBe("/work-orders?" + search);
  const figures = host.querySelector('[aria-label="昨日工作记录"]')!;
  expect(figures.textContent).toContain("新分配给我0");
  expect(figures.textContent).toContain("我已处理4");
  expect(figures.textContent).toContain("工单查看次数暂未记录");
  await act(async () => root.render(<WorkbenchProvider active><MessageCenter /></WorkbenchProvider>));
  expect(host.querySelector('a[href="/work-orders?record=m"]')?.textContent).toContain("已转派给我");
  const read = [...host.querySelectorAll("button")].find(button => button.textContent === "全部标为已读")!;
  await act(async () => read.click());
  expect(read.disabled).toBe(true);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/workbench"))).toHaveLength(1);
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  expect(host.querySelector('a[href="/work-orders?queue=available&record=a"]')).not.toBeNull();
});
test("request in flight or denied never appears as an empty personal queue; retry can return a real empty result", async () => {
  let resolve!: (response: Response) => void;
  const personal = vi.fn().mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }))
    .mockResolvedValueOnce(Response.json({...result, mine_count: 0, mine: [], available_count: 0, available: [], messages: [], recent: []}));
  vi.stubGlobal("fetch", (url: string) => url.endsWith("/workbench") ? personal() : Promise.resolve(Response.json({})));
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  expect(host.querySelector('[role="status"]')).not.toBeNull();
  expect(host.textContent).not.toContain("当前没有");
  await act(async () => resolve(Response.json({error:{message:"无审核权限"}}, {status:403})));
  expect(notifications.error).toHaveBeenCalledWith("无审核权限", expect.any(Object));
  expect(host.textContent).not.toContain("无审核权限");
  expect(host.querySelector('[aria-label="昨日工作记录"]')).toBeNull();
  const options = notifications.error.mock.calls[0][1] as {action: {onClick: () => void}};
  await act(async () => options.action.onClick());
  expect(host.textContent).toContain("当前没有分配给你的待处理工单。");
  await act(async () => root.render(<WorkbenchProvider active><MessageCenter /></WorkbenchProvider>));
  expect(host.textContent).toContain("暂无与你有关的工单提醒。");
});

test("header refresh reloads all three resources and stays busy until the last one settles", async () => {
  const target = document.createElement("span");
  const fetcher = vi.fn(async (url: string) => Response.json(url.endsWith("/workbench") ? result : {}));
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<HeaderActionTarget.Provider value={target}>
    <WorkbenchProvider active><Workbench /></WorkbenchProvider>
  </HeaderActionTarget.Provider>));
  const button = target.querySelector<HTMLButtonElement>('[aria-label="刷新工作台"]')!;
  expect(button.disabled).toBe(false);
  let resolve!: (response: Response) => void;
  fetcher.mockClear().mockImplementation(async url => url.endsWith("/summary")
    ? new Promise<Response>(done => { resolve = done; })
    : Response.json(url.endsWith("/workbench") ? result : {}));
  await act(async () => button.click());
  expect(fetcher.mock.calls.map(([url]) => url).sort()).toEqual([
    "/admin/v1/product/overview", "/admin/v1/product/work-orders/summary", "/admin/v1/product/work-orders/workbench",
  ]);
  expect(button.disabled).toBe(true);
  await act(async () => resolve(Response.json({})));
  expect(button.disabled).toBe(false);
  await act(async () => root.render(<WorkbenchProvider active><MessageCenter /></WorkbenchProvider>));
  expect(target.childElementCount).toBe(0);
});
test("trend presets: 7 days uses the workbench snapshot, 30 days and custom read a range ending yesterday", async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(url.includes("/workbench/trend")
    ? { trend: [{ day: "2026-11-01", pending: 1, handled: 2 }] } : url.endsWith("/workbench") ? result : {}));
  vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  const trend = host.querySelector('[aria-label="我的工单趋势"]')!;
  const preset = (label: string) => [...trend.querySelectorAll("button")].find(button => button.textContent === label)!;
  expect(fetcher.mock.calls.some(([url]) => url.includes("/workbench/trend"))).toBe(false);
  const yesterday = addDays(shanghaiToday(), -1);
  await act(async () => preset("30天").click());
  expect(fetcher).toHaveBeenCalledWith(`/admin/v1/product/work-orders/workbench/trend?from=${addDays(yesterday, -29)}&to=${yesterday}`,
    expect.objectContaining({ method: "GET" }));
  await act(async () => preset("自定义").click());
  expect(trend.querySelector(`[aria-label="开始日期：${addDays(yesterday, -6)}"]`)).not.toBeNull();
  expect(trend.querySelector(`[aria-label="结束日期：${yesterday}"]`)).not.toBeNull();
  expect(fetcher).toHaveBeenCalledWith(`/admin/v1/product/work-orders/workbench/trend?from=${addDays(yesterday, -6)}&to=${yesterday}`,
    expect.objectContaining({ method: "GET" }));
});

test.each([
  ['2026-99-99', '2026-12-14'],
  ['2026-12-14', '2026-12-01'],
  ['2020-01-01', '2026-12-14'],
  ['2099-01-01', '2099-01-02'],
])('非法自定义范围 %s 到 %s 使用安全的昨日前范围', async (from, to) => {
  queryStore.value = { wb_trend: 'custom', wb_from: from, wb_to: to };
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => { requests.push(url); return Response.json(url.endsWith('/workbench') ? result : { trend: [] }); });
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  const trend = requests.find(url => url.includes('/workbench/trend?'))!;
  const yesterday = addDays(shanghaiToday(), -1);
  expect(trend).toContain(`from=${addDays(yesterday, -6)}&to=${yesterday}`);
  expect(host.querySelector('[aria-label="查看昨日已处理工单"]')?.getAttribute('href')).toBe('/work-orders?queue=handled&activity_date=2026-11-19');
});
