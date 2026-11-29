// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dailyOnlineSamples, MetricSparkline } from "@/live/metric-sparkline";

test("daily online series use Shanghai days, real daily peaks and chronologically last samples", () => {
  const samples = [
    {captured_at:"2026-11-01T18:00:00Z",logged_in_count:4},
    {captured_at:"2026-11-01T15:59:00Z",logged_in_count:10},
    {captured_at:"2026-11-01T17:00:00Z",logged_in_count:9},
    {captured_at:"2026-11-01T15:00:00Z",logged_in_count:12},
    {captured_at:"2026-11-03T17:00:00Z",logged_in_count:0},
    {captured_at:"2026-11-03T18:00:00Z",logged_in_count:null},
  ];
  const days = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"].map(day => Date.parse(day));
  expect(dailyOnlineSamples(samples, "latest")).toEqual(days.map((time, i) => ({time,value:[10,4,null,0][i]})));
  expect(dailyOnlineSamples(samples, "peak")).toEqual(days.map((time, i) => ({time,value:[12,9,null,0][i]})));
  expect(dailyOnlineSamples(samples.slice(0, 1), "latest")).toEqual([]);
  expect(dailyOnlineSamples([], "peak")).toEqual([]);
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 320, 144));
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

test("missing days split the line and the caption states the daily metric", async () => {
  const points = [1,2,null,4,5].map((value, time) => ({time,value}));
  await act(async () => root.render(<MetricSparkline label="最近采样在线" points={points} caption="每日末次采样" />));
  const curve = host.querySelector(".recharts-area-curve")!;
  expect(curve.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("最近采样在线 · 每日末次采样");
});

test("latest and peak highlight one real point, resolving tied peaks to the latest day", async () => {
  const points = [9,9,0].map((value,time) => ({time,value}));
  await act(async () => root.render(<MetricSparkline label="在线" points={points} caption="每日峰值" emphasis="peak" />));
  expect(host.querySelectorAll('[data-metric-point="peak"]')).toHaveLength(1);
  expect(host.querySelector('[data-metric-point="peak"]')?.getAttribute("data-time")).toBe("1");
  expect(host.querySelector('[data-metric-point="peak"]')?.getAttribute("fill")).toBe("var(--card)");
  expect(host.querySelector('[data-metric-halo="latest"]')).toBeNull();
  await act(async () => root.render(<MetricSparkline label="在线" points={points} caption="每日末次采样" emphasis="latest" />));
  expect(host.querySelectorAll('[data-metric-point="latest"]')).toHaveLength(1);
  expect(host.querySelector('[data-metric-point="latest"]')?.getAttribute("data-value")).toBe("0");
  expect(host.querySelector('[data-metric-point="latest"]')?.getAttribute("fill")).toBe("var(--metric-trend-color)");
  expect(host.querySelector('[data-metric-halo="latest"]')).not.toBeNull();
});

test("wide trends expose dates and counts through keyboard navigation, including real zero", async () => {
  const points = [8, 0].map((value, index) => ({time:Date.parse(`2026-11-0${index + 1}`), value}));
  await act(async () => root.render(<MetricSparkline label="在线" points={points} caption="每日末次采样" />));
  expect(host.querySelector(".recharts-cartesian-grid-horizontal")).not.toBeNull();
  const chart = host.querySelector<SVGElement>('.recharts-surface[tabindex="0"]')!;
  expect(chart).not.toBeNull();
  await act(async () => chart.dispatchEvent(new FocusEvent("focusin", {bubbles:true})));
  await act(async () => chart.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowRight", bubbles:true})));
  await vi.waitFor(() => {
    const tooltip = host.querySelector(".recharts-tooltip-wrapper");
    expect(tooltip?.textContent).toContain("2026年11月2日");
    expect(tooltip?.textContent).toContain("0 人");
  });
});
