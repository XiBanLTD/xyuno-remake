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
  let readAll = false;
  const marks: unknown[] = [];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/notices/read")) { marks.push(JSON.parse(String(init?.body))); readAll = true; return Response.json({ marked: 1 }); }
    const messages = result.messages.map(item => ({ ...item, read: readAll }));
    if (url.includes("/work-orders/notices?")) return Response.json({ items: messages, next_cursor: null });
    return Response.json(url.endsWith("/summary") ? { mine: { creator: 1 }, team: { creator: 3 } }
      : url.endsWith("/overview") ? { pending: { tickets: 5 } } : { ...result, messages, unread_count: readAll ? 0 : 1 });
  }); vi.stubGlobal("fetch", fetcher);
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  expect(host.querySelector('[aria-label="我的工单"]')?.textContent).not.toContain("通过时间：");
  const queueSection = host.querySelector('[aria-label="我的工单"]')!;
  const todoSection = host.querySelector('[aria-label="当前待办"]')!;
  const trendSection = host.querySelector('[aria-label="我的工单趋势"]')!;
  expect(queueSection.compareDocumentPosition(todoSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(todoSection.compareDocumentPosition(trendSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(queueSection.querySelector('time')?.getAttribute('datetime')).toBe(at);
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
  expect(host.querySelector('a[href^="/work-orders?record=m"]')).toBeNull();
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
  expect(host.querySelector('a[href^="/work-orders?record=m&back="]')?.textContent).toContain("已转派给我");
  expect(host.querySelector('[aria-label="未读"]')).not.toBeNull();
  expect(host.textContent).not.toContain("刷新页面后会重置");
  const read = [...host.querySelectorAll("button")].find(button => button.textContent === "全部标为已读")!;
  expect(read.disabled).toBe(false);
  await act(async () => read.click());
  // Marks go to the server up to the newest loaded notice; the read state then comes from a fresh workbench read.
  expect(marks).toEqual([{ before: at }]);
  expect(read.disabled).toBe(true);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/workbench")).length).toBeGreaterThan(1);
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

test.each([null, 0])("统计缺失值和零值保留各自入口语义：%s", async value => {
  const data = { ...result, mine_count: value, available_count: value,
    yesterday: { ...result.yesterday, handled: value, reviewed: value } };
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/workbench") ? data : {}));
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  const stats = host.querySelector('[aria-label="我的工单统计"]')!;
  const cards = [...stats.querySelectorAll('dl > div')];
  expect(cards).toHaveLength(4);
  for (const [index, query] of ["queue=mine", "queue=available",
    "queue=handled&activity_date=2026-11-19", "queue=reviewed&activity_date=2026-11-19"].entries()) {
    const card = cards[index];
    expect(card.querySelector("dd")?.textContent).toContain(value == null ? "—" : "0");
    expect(card.querySelector("a")?.getAttribute("href") ?? null).toBe(value == null ? null : "/work-orders?" + query);
    expect(card.querySelector("dt button")).not.toBeNull();
    expect(card.querySelector("a button")).toBeNull();
    if (value === 0) {
      const link = card.querySelector("a")!;
      const description = document.getElementById(link.getAttribute("aria-describedby")!);
      expect(description?.textContent).toBe("0");
    }
  }
});

test("昨日日期无效时保留统计并只关闭昨日入口", async () => {
  const data = { ...result, yesterday: { ...result.yesterday, date: "2026-99-99" } };
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/workbench") ? data : {}));
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  const stats = host.querySelector('[aria-label="我的工单统计"]')!;
  expect([...stats.querySelectorAll("dd")].map(item => item.textContent)).toEqual(["7查看工单", "2查看工单", "4", "3"]);
  expect([...stats.querySelectorAll("a")].map(item => item.getAttribute("href"))).toEqual([
    "/work-orders?queue=mine", "/work-orders?queue=available",
  ]);
});


test.each([null, "", "invalid-time"])("队列空或非法时间 %s 显示缺失，切换保留零和未知计数", async value => {
  const title = "完整可读的长工单标题".repeat(12);
  const data = { ...result, mine_count: 0, available_count: null,
    mine: [{ ...result.mine[0], display_title: title, created_at: value, approved_at: value }],
    available: [{ ...result.available[0], created_at: at, approved_at: at }],
    recent: [{ ...result.recent[0], at: value }] };
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/workbench") ? data : {}));
  await act(async () => root.render(<WorkbenchProvider active><Workbench /></WorkbenchProvider>));
  const section = host.querySelector('[aria-label="我的工单"]')!;
  const buttons = [...section.querySelectorAll("button")];
  expect(buttons[0].textContent).toBe("待我处理 0");
  expect(buttons[1].textContent).toBe("我可领取 —");
  expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
  expect(section.querySelector("li time")).toBeNull();
  expect(section.querySelector("li")?.textContent).toContain("—");
  expect(section.textContent).not.toMatch(/Invalid Date|1970/);
  const titleNode = section.querySelector(`[title="${title}"]`)!;
  expect(titleNode.textContent).toBe(title);
  expect(titleNode.className).not.toContain("truncate");
  if (value) expect(section.textContent).toContain("通过时间：—");
  else expect(section.textContent).not.toContain("通过时间：");
  await act(async () => buttons[1].click());
  expect(queryStore.value.wb_queue).toBe("available");
  expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
  expect(section.querySelector('a[href="/work-orders?queue=available"]')).not.toBeNull();
  expect(section.querySelector("time")?.getAttribute("datetime")).toBe(at);
  expect(section.textContent).toContain("通过时间：" + new Date(at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }));
});
test("消息标记失败时保持未读并提示；消息中心按服务端筛选分页", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    if (url.endsWith("/notices/read")) return Response.json({ code: "unavailable", message: "暂不可用" }, { status: 503 });
    if (url.includes("/work-orders/notices?")) return Response.json({ items: [{ ...result.messages[0], read: false }], next_cursor: "n2" });
    return Response.json({ ...result, messages: [{ ...result.messages[0], read: false }], unread_count: 3 });
  }));
  queryStore.value = { msg_filter: "unread", q: "待审" };
  await act(async () => root.render(<WorkbenchProvider active><MessageCenter /></WorkbenchProvider>));
  const listed = new URL(urls.find(url => url.includes("/work-orders/notices?"))!, "http://localhost").searchParams;
  expect(Object.fromEntries(listed)).toMatchObject({ unread: "1", q: "待审", limit: "10" });
  const link = host.querySelector<HTMLAnchorElement>('a[href^="/work-orders?record=m"]')!;
  await act(async () => link.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(notifications.error).toHaveBeenCalledWith(expect.stringContaining("未能标记已读"));
  expect(host.querySelector('[aria-label="未读"]')).not.toBeNull();
});
