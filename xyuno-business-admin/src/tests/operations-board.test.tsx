import { checked } from './ui-controls'
// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BoardCharts, TodoOverview } from "../live/operations-board";
import { SnapshotTrend } from "../live/snapshot-trend";

vi.mock("@tanstack/react-router", () => ({
  Link: ({children, search, params, ...props}: {children?: ReactNode;search: Record<string,string>;params:{module:string}}) =>
    <a {...props} href={"/" + params.module + "?" + new URLSearchParams(search)}>{children}</a>,
}));

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 420, 180));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("dense snapshot trends keep isolated zero points and selectable details while hiding routine dots", async () => {
  const start = Date.parse("2026-08-01T00:00:00Z");
  const points = Array.from({length:90}, (_, index) => ({
    time:new Date(start + index * 86400000).toISOString(),
    current:index === 44 || index === 46 ? undefined : index === 45 ? 0 : 5,
  }));
  await act(async () => root.render(<SnapshotTrend points={points} label="登录在线" unit="人" hourly={false}
    linked={false} compare={false} comparing={false} issue="" start={start} end={start + 90 * 86400000 - 1} bucketMs={86400000}/>));
  expect(host.querySelectorAll('[data-snapshot-dot="current"]')).toHaveLength(1);
  const picker = host.querySelector<HTMLButtonElement>('button[aria-label="登录在线快照明细：选择日期"]')!;
  await act(async () => picker.click());
  // Navigate from the last bucket's month back to the selected September bucket.
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="前往上个月"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-09-15"]:not([data-outside]) button')!.click());
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toContain("本期　0 人");
  expect(picker.getAttribute("aria-label")).toBe("登录在线快照明细：2026-09-15");
  await act(async () => picker.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-09-14"]:not([data-outside]) button')!.click());
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toContain("本期　无快照");
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="清除登录在线快照明细"]')!.click());
  expect(host.querySelector('[aria-live="polite"]')).toBeNull();
});

test("snapshot readings switch a single trend and retain expanded linked charts, comparisons and date drilldown", async () => {
  const start = Date.parse("2026-11-10T16:00:00Z"), end = Date.parse("2026-11-12T16:00:00Z");
  const sample = {captured_at:"2026-11-11T06:00:00Z",logged_in_count:0,guest_count:5,active_sessions:2,voice_playing:3};
  const prior = {...sample,captured_at:"2026-11-09T04:00:00Z",guest_count:0};
  await act(async () => root.render(<BoardCharts range="custom"
    comparison={{start,end,loading:false,error:"",data:{online_series:[prior]}}}
    filters={{tenant_id:"tenant-b",author:"creator-1"}}
    data={{online_series:[sample],feature_top:[{feature:"work_like",label:"作品点赞",calls:5}]}}/>));
  const labels = ["登录在线", "游客在线", "活跃会话", "语音播放中"];
  const cards = [...host.querySelectorAll(".board-strip > div")];
  expect(cards.map(card => card.querySelector(".snapshot-reading-label")?.textContent)).toEqual(labels);
  expect(cards[3].textContent).toContain("3");
  expect(cards[3].querySelector("button")?.getAttribute("aria-label")).toContain("最近快照 3 个");
  const snapshotSection = host.querySelector('[aria-labelledby="snapshot-metrics"]')!;
  expect(snapshotSection.textContent?.match(/本期最近快照/g)).toHaveLength(1);
  expect(snapshotSection.textContent?.match(/前期最近快照/g)).toHaveLength(1);
  expect(cards.every(card => !card.textContent?.includes("最近快照"))).toBe(true);
  const help = cards[0].querySelector<HTMLButtonElement>('button[aria-label="登录在线的指标说明"]')!;
  await act(async () => help.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("90 秒");
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true})));
  expect(help.getAttribute("aria-expanded")).toBe("false");
  await act(async () => help.click());
  expect(help.getAttribute("aria-expanded")).toBe("true");
  await act(async () => help.click());
  expect(help.getAttribute("aria-expanded")).toBe("false");
  const trendTitles = () => [...host.querySelectorAll(".board-trends h2")].map(node => node.textContent);
  expect(trendTitles()).toEqual(["登录在线趋势"]);
  expect(host.querySelectorAll(".board-strip .snapshot-reading-trend")).toHaveLength(4);
  expect(host.querySelectorAll(".board-strip button button")).toHaveLength(0);
  expect(cards[3].querySelector("[data-reading-latest]")?.getAttribute("data-reading-latest")).toBe("3");
  for (const label of labels) {
    const reading = host.querySelector<HTMLButtonElement>(`button[aria-label^="查看${label}趋势"]`)!;
    await act(async () => reading.click());
    expect(reading.getAttribute("aria-pressed")).toBe("true");
    expect(trendTitles()).toEqual([label + "趋势"]);
  }
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="查看登录在线趋势"]')!.click());
  const fixed = host.querySelector<HTMLElement>('[aria-labelledby="business-charts"]')!;
  const headings = () => [...fixed.querySelectorAll(".board-panel h2")].map(node => node.textContent);
  const titles = ["功能调用排行", "每日登录在线峰值", "用户在线时长分布", "转化漏斗"];
  expect(headings()).toEqual(titles);
  const trend = host.querySelector(".board-trends section")!;
  const point = trend.querySelectorAll<SVGRectElement>('rect[cursor="pointer"]')[0];
  expect(point).toBeDefined();
  await act(async () => point.dispatchEvent(new MouseEvent("click", {bubbles:true})));
  expect(trend.querySelector('[aria-live]')?.textContent).toContain("本期　0 人");
  const [currentLegend, priorLegend] = trend.querySelectorAll<HTMLButtonElement>(".board-key button");
  await act(async () => currentLegend.click());
  expect(currentLegend.getAttribute("aria-pressed")).toBe("false");
  expect(priorLegend.disabled).toBe(true);
  expect(trend.querySelector('[aria-live]')?.textContent).not.toContain("本期");
  await act(async () => currentLegend.click());
  await act(async () => trend.querySelector<HTMLButtonElement>('.snapshot-time-date')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-11-12"]:not([data-outside]) button')!.click());
  expect(trend.querySelector('[aria-live]')?.textContent).toContain("本期　无快照");
  expect(cards[1].textContent).toContain("新增 5 人");
  const expand = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "展开四图")!;
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  await act(async () => expand.click());
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  expect(trendTitles()).toEqual(labels.map(label => label + "趋势"));
  const linked = host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')[1];
  expect(linked.disabled).toBe(false);
  expect(checked(linked)).toBe(true);
  expect(host.querySelectorAll('.snapshot-time-date')).toHaveLength(1);
  const sharedPicker = host.querySelector<HTMLButtonElement>('.snapshot-time-date')!;
  expect(sharedPicker.getAttribute('aria-label')).toBe('四图快照明细：选择日期');
  await act(async () => sharedPicker.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-11-11"]:not([data-outside]) button')!.click());
  expect(host.querySelectorAll('.snapshot-trend-selection')).toHaveLength(4);
  expect([...host.querySelectorAll('.snapshot-trend-selection')].every(tip => tip.parentElement?.className === 'snapshot-trend-plot')).toBe(true);
  expect([...host.querySelectorAll('.snapshot-trend-selection')].map(tip => tip.textContent)).toEqual(expect.arrayContaining([
    expect.stringContaining('本期　0 人'), expect.stringContaining('本期　5 人'),
  ]));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="清除四图快照明细"]')!.click());
  expect(host.querySelectorAll('.snapshot-trend-selection')).toHaveLength(0);
  await act(async () => linked.click());
  expect(checked(linked)).toBe(false);
  expect(host.querySelectorAll('.snapshot-time-date')).toHaveLength(4);
  const independentPickers = host.querySelectorAll<HTMLButtonElement>('.snapshot-time-date');
  await act(async () => independentPickers[0].click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-11-11"]:not([data-outside]) button')!.click());
  expect(host.querySelectorAll('.snapshot-trend-selection')).toHaveLength(1);
  expect(independentPickers[1].getAttribute('aria-label')).toContain('选择日期');
  await act(async () => linked.click());
  expect(checked(linked)).toBe(true);
  expect(headings()).toEqual(titles);
  const day = host.querySelector<HTMLAnchorElement>('[aria-label="2026-11-11 · 登录在线峰值 0"]')!;
  const query = new URL(day.href).searchParams;
  expect([query.get("range"),query.get("tenant_id"),query.get("author")])
    .toEqual(["custom","tenant-b","creator-1"]);
  expect(Date.parse(query.get("from")!)).toBe(start);
  expect(Date.parse(query.get("to")!)).toBe(start + 86400000 - 1);
  expect(host.querySelector('[aria-label="2026-11-12 · 无快照"]')).not.toBeNull();
  expect(host.querySelector('a[aria-label="2026-11-13 · 无快照"]')).toBeNull();
  expect(host.querySelector(".board-rank a")?.getAttribute("href")).toContain("feature=work_like");
  const compare = host.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  await act(async () => compare.click());
  expect(host.querySelectorAll(".board-key button")).toHaveLength(4);
  expect(trendTitles()).toEqual(labels.map(label => label + "趋势"));
  expect(headings()).toEqual(titles);
  expect(host.querySelector('[aria-label="2026-11-11 · 登录在线峰值 0"]')).not.toBeNull();
  await act(async () => expand.click());
  expect(trendTitles()).toEqual(["登录在线趋势"]);
  expect(host.querySelectorAll('[role="checkbox"]')).toHaveLength(1);
  await act(async () => expand.click());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="查看游客在线趋势"]')!.click());
  expect(trendTitles()).toEqual(["游客在线趋势"]);
  expect(expand.getAttribute("aria-expanded")).toBe("false");
});

test("an empty online period preserves unknown readings in single and expanded charts", async () => {
  await act(async () => root.render(<BoardCharts range="24h" data={{online_series:[]}}
    comparison={{start:Date.parse("2026-11-11T00:00:00Z"),end:Date.parse("2026-11-12T00:00:00Z"),loading:false,error:"",data:{online_series:[]}}} />));
  const cards = [...host.querySelectorAll(".board-snapshot-card")];
  expect(cards).toHaveLength(4);
  for (const card of cards) {
    expect(card.querySelector("strong")?.textContent).toContain("—");
    expect(card.querySelector("button")?.getAttribute("aria-label")).toContain("最近快照 未知");
  }
  expect(host.textContent).toContain("本期暂无快照；前期暂无快照");
  expect(host.querySelectorAll(".board-trends .board-no-data")).toHaveLength(1);
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "展开四图")!.click());
  expect(host.querySelectorAll(".board-trends .board-no-data")).toHaveLength(4);
});

test("todo counts link to the same source, queue and status and omit inaccessible modules", async () => {
  await act(async () => root.render(<TodoOverview loading={false} error="" summary={{
    mine: { creator: 1, publication: 0, support: 2 }, team: { creator: 3, publication: 1, support: 3 }, available: 0, exception: 1,
  }} pending={{ tickets: 4, earnings: 2 }} />));
  const links = () => [...host.querySelectorAll("a")].map(node => [node.textContent, node.getAttribute("href")]);
  expect(links()).toEqual([
    ["作品发布审核审核工单0", "/work-orders?queue=mine&source=publication"],
    ["创作者申请审核工单1", "/work-orders?queue=mine&source=creator"],
    ["客服工单审核审核工单2", "/work-orders?queue=mine&source=support"],
    ["我可领取工单队列0", "/work-orders?queue=available"],
  ]);
  await act(async () => [...host.querySelectorAll("button")].find(node => node.textContent === "团队待办")!.click());
  expect(links()).toEqual([
    ["作品发布审核审核工单1", "/work-orders?queue=team&source=publication"],
    ["创作者申请审核工单3", "/work-orders?queue=team&source=creator"],
    ["客服工单审核审核工单3", "/work-orders?queue=team&source=support"],
    ["客服待处理客服工单4", "/tickets?status=open"],
    ["收益结算财务管理2", "/earnings?status=ready"],
    ["执行异常工单队列1", "/work-orders?queue=exception"],
  ]);
});
