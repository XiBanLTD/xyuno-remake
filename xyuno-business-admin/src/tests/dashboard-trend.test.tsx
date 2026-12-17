// @vitest-environment jsdom
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DashboardTrend, featureTrendSeries } from "@/live/domains/analytics/dashboard-trend";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 500, 240));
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

test.each([false,true])("data marks and keyboard-selectable time report the actual visible values (bars: %s)", async bar => {
  const items = [
    {day:"2026-11-16",dau:0,wau:9},
    {day:"2026-11-17",dau:8,wau:null},
  ];
  await act(async () => root.render(<DashboardTrend items={items} periodField="day" fields={["dau","wau"]}
    seriesLabels={{dau:"日活",wau:"周活"}} units="人" description="截至当天的去重用户数" bar={bar} />));
  const targets = host.querySelectorAll('svg rect[cursor="pointer"]');
  expect(targets).toHaveLength(2);
  expect(Number(targets[1].getAttribute("x"))).toBeGreaterThan(Number(targets[0].getAttribute("x")));
  await act(async () => {targets[1].dispatchEvent(new MouseEvent("click", {bubbles:true}));});
  const select = host.querySelector('[role="combobox"]')!;
  expect(select.textContent).toContain("2026-11-17");
  expect(host.querySelector("dl")?.textContent).toContain("日活8 人周活无记录");
  await chooseSelect(select, items[0].day);
  expect(host.querySelector("dl")?.textContent).toContain("日活0 人周活9 人");
  const weekly = [...host.querySelectorAll("button")].find(b => b.textContent === "周活")!;
  await act(async () => weekly.click());
  expect(weekly.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector("dl")?.textContent).toBe("日活0 人");
});

test("clicking the pinned period again clears the detail", async () => {
  await act(async () => root.render(<DashboardTrend items={[{day:"2026-11-16",dau:3},{day:"2026-11-17",dau:5}]}
    periodField="day" fields={["dau"]} seriesLabels={{dau:"日活"}} units="人" description="日活" />));
  const target = host.querySelectorAll('svg rect[cursor="pointer"]')[1];
  await act(async () => {target.dispatchEvent(new MouseEvent("click", {bubbles:true}));});
  expect(host.querySelector("dl")?.textContent).toBe("日活5 人");
  await act(async () => {target.dispatchEvent(new MouseEvent("click", {bubbles:true}));});
  expect(host.querySelector("dl")).toBeNull();
});
test("large values keep thousands separators in the selected period detail", async () => {
  await act(async () => root.render(<DashboardTrend items={[{day:"2026-11-16",calls:48620}]} periodField="day"
    fields={["calls"]} seriesLabels={{calls:"调用"}} units="次" description="调用次数" />));
  await chooseSelect(host.querySelector('[role="combobox"]')!, "2026-11-16");
  expect(host.querySelector("dl")?.textContent).toBe("调用48,620 次");
});
test("sparse feature aggregates show zero calls only inside reported buckets", () => {
  expect(featureTrendSeries([
    {bucket:"2026-11-16",feature:"b",calls:4}, {bucket:"2026-11-18",feature:"a",calls:2},
  ])).toEqual({fields:["a","b"], items:[
    {bucket:"2026-11-16",a:0,b:4}, {bucket:"2026-11-18",a:2,b:0},
  ]});
});

test("custom header keeps the interactive legend and at least one series visible", async () => {
  await act(async () => root.render(<DashboardTrend items={[{ day: "2026-12-01", total: 6, risk_count: 2 }]}
    periodField="day" fields={["total", "risk_count"]} seriesLabels={{ total: "检测请求", risk_count: "检出风险" }} units="次" detail={false}
    renderHeader={legend => <header><div><h2>已关联行为趋势</h2>{legend}</div><p>6 次检测 · 2 次风险</p></header>} />));
  const header = host.querySelector("header")!;
  const buttons = header.querySelectorAll("button");
  expect(buttons).toHaveLength(2);
  expect(header.querySelector("h2")?.parentElement?.contains(buttons[0])).toBe(true);
  expect(header.querySelector("p")?.textContent).toBe("6 次检测 · 2 次风险");
  await act(async () => buttons[0].click());
  expect(buttons[0].getAttribute("aria-pressed")).toBe("false");
  expect(buttons[1].disabled).toBe(true);
  await act(async () => buttons[0].click());
  expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
  expect(buttons[1].disabled).toBe(false);
  await act(async () => buttons[1].click());
  expect(buttons[0].disabled).toBe(true);
  expect(buttons[1].getAttribute("aria-pressed")).toBe("false");
});

test("titled chart uses one section heading and one compact empty state", async () => {
  await act(async () => root.render(<DashboardTrend panel title="功能趋势" items={[]} periodField="day"
    fields={["calls"]} seriesLabels={{ calls: "调用" }} units="次" description="已记录调用" />));
  expect(host.querySelectorAll("h2")).toHaveLength(1);
  expect([...host.querySelectorAll("h3")].some(node => !node.textContent?.trim())).toBe(false);
  expect(host.querySelector("h2 button")).not.toBeNull();
  expect(host.querySelector("h2")?.textContent).toBe("功能趋势");
  expect(host.textContent?.match(/暂无趋势数据/g)).toHaveLength(1);
  expect(host.querySelector("svg.recharts-surface")).toBeNull();
  expect(host.querySelector("[class*=h-60]")).toBeNull();
});

test("default chart keeps the original heading and empty container", async () => {
  await act(async () => root.render(<DashboardTrend title="旧图表" items={[]} periodField="day"
    fields={["calls"]} seriesLabels={{calls:"调用"}} units="次" />));
  expect(host.querySelector("h3")?.textContent).toBe("旧图表");
  expect(host.querySelector("h2")).toBeNull();
  expect(host.querySelector("p")?.className).toContain("min-h-32");
});
