// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DurationDistribution } from "../live/domains/analytics/duration-distribution";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 180, 155));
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

test("a sector pins its data, legend focus previews another bucket, and Escape restores the total", async () => {
  await act(async () => root.render(<DurationDistribution groups={[
    {label:"0–1分钟",value:3}, {label:"1–5分钟",value:1}, {label:"15分钟以上",value:0},
  ]}/>));
  const [first, next, empty] = host.querySelectorAll("button");
  const detail = host.querySelector('[aria-live]')!;
  const sector = host.querySelector(".recharts-pie-sector path")!;
  expect(sector).not.toBeNull();
  expect(first.textContent).toContain("3 人75%");
  expect(next.textContent).toContain("1 人25%");
  expect(empty.textContent).toContain("0 人0%");
  await act(async () => sector.dispatchEvent(new MouseEvent("click", {bubbles:true})));
  expect(first.getAttribute("aria-pressed")).toBe("true");
  expect(detail.textContent).toContain("3 人，占 4 人的 75%");
  await act(async () => next.focus());
  expect(detail.textContent).toContain("1 人，占 4 人的 25%");
  await act(async () => next.blur());
  expect(detail.textContent).toContain("75%");
  await act(async () => empty.click());
  expect(detail.textContent).toContain("0 人，占 4 人的 0%");
  expect(first.getAttribute("aria-pressed")).toBe("false");
  await act(async () => empty.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true})));
  expect(detail.textContent).toContain("共 4 人");
  expect(host.querySelector(".board-donut svg[tabindex='0']")).toBeNull();
});
test("an empty period has an explicit empty state without a fictitious sector", async () => {
  await act(async () => root.render(<DurationDistribution groups={[{label:"0–1分钟", value:0}]}/>));
  expect(host.querySelector(".recharts-pie-sector")).toBeNull();
  expect(host.querySelector("button")?.disabled).toBe(true);
  expect(host.querySelector(".board-donut-percent")?.textContent).toBe("—");
  expect(host.textContent).toContain("暂无符合条件的用户");
});

test("a small nonzero bucket remains distinguishable from zero in the legend", async () => {
  await act(async () => root.render(<DurationDistribution groups={[
    {label:"0–1分钟",value:9999}, {label:"1–5分钟",value:1},
  ]}/>));
  expect(host.querySelectorAll(".board-donut-percent")[1].textContent).toBe("<0.1%");
});
