// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MetricSparkline } from "@/live/metric-sparkline";
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 80, 38));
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
const dotHeights = () => [...host.querySelectorAll("circle")].map(dot => Number(dot.getAttribute("cy")));
test("period comparison slope reflects the relative change instead of spanning the full height", async () => {
  await act(async () => root.render(<MetricSparkline label="活跃用户" series={{kind:"periods", previous:100, current:101}} />));
  const [previous, current] = dotHeights();
  expect(previous - current).toBeGreaterThan(0);
  expect(previous - current).toBeLessThan(1);
  await act(async () => root.render(<MetricSparkline label="活跃用户" series={{kind:"periods", previous:50, current:100}} />));
  const [half, full] = dotHeights();
  expect(half - full).toBeGreaterThan(10);
});
