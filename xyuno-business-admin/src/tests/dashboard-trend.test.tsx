// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DashboardTrend, featureTrendSeries } from "@/live/dashboard-trend";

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
  const select = host.querySelector("select")!;
  expect(select.value).toBe("2026-11-17");
  expect(host.querySelector("dl")?.textContent).toContain("日活8 人周活无记录");
  await act(async () => {
    select.value = items[0].day;
    select.dispatchEvent(new Event("change", {bubbles:true}));
  });
  expect(host.querySelector("dl")?.textContent).toContain("日活0 人周活9 人");
  const weekly = [...host.querySelectorAll("button")].find(b => b.textContent === "周活")!;
  await act(async () => weekly.click());
  expect(weekly.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector("dl")?.textContent).toBe("日活0 人");
});

test("sparse feature aggregates show zero calls only inside reported buckets", () => {
  expect(featureTrendSeries([
    {bucket:"2026-11-16",feature:"b",calls:4}, {bucket:"2026-11-18",feature:"a",calls:2},
  ])).toEqual({fields:["a","b"], items:[
    {bucket:"2026-11-16",a:0,b:4}, {bucket:"2026-11-18",a:2,b:0},
  ]});
});
