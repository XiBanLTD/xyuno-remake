// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BoardCharts } from "../live/operations-board";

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

test("switching metrics updates heatmap scope, matched-day drilldown and linked controls", async () => {
  const start = Date.parse("2026-11-10T16:00:00Z"), end = Date.parse("2026-11-12T16:00:00Z");
  const sample = {captured_at:"2026-11-11T06:00:00Z",logged_in_count:0,guest_count:5,active_sessions:2,running_tasks:0};
  const prior = {...sample,captured_at:"2026-11-09T04:00:00Z",guest_count:0};
  await act(async () => root.render(<BoardCharts range="custom"
    comparison={{start,end,loading:false,error:"",data:{online_series:[prior]}}}
    filters={{tenant_id:"tenant-b",author:"creator-1"}}
    data={{online_series:[sample],feature_top:[{feature:"work_like",label:"作品点赞",calls:5}]}}/>));
  const guest = host.querySelector<HTMLButtonElement>('button[aria-label="查看游客在线趋势"]')!;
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
  const details = trend.querySelector("select")!;
  await act(async () => {
    details.selectedIndex = 2;
    details.dispatchEvent(new Event("change", {bubbles:true}));
  });
  expect(trend.querySelector('[aria-live]')?.textContent).toContain("本期　无快照");
  expect(guest.textContent).toContain("新增 5 人");
  const linked = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1];
  expect(linked.disabled).toBe(true);
  await act(async () => guest.click());
  expect(linked.disabled).toBe(false);
  expect(host.textContent).toContain("每日游客在线分布");
  const day = host.querySelector<HTMLAnchorElement>('[aria-label="2026-11-11 · 游客在线峰值 5"]')!;
  const query = new URL(day.href).searchParams;
  expect([query.get("range"),query.get("tenant_id"),query.get("author"),query.get("metric")])
    .toEqual(["custom","tenant-b","creator-1","guest_count"]);
  expect(Date.parse(query.get("from")!)).toBe(start);
  expect(Date.parse(query.get("to")!)).toBe(start + 86400000 - 1);
  expect(host.querySelector('[aria-label="2026-11-12 · 无快照"]')).not.toBeNull();
  expect(host.querySelector('a[aria-label="2026-11-13 · 无快照"]')).toBeNull();
  expect(host.querySelector(".board-rank a")?.getAttribute("href")).toContain("feature=work_like");
  await act(async () => guest.click());
  expect(linked.disabled).toBe(true);
  expect(host.textContent).toContain("每日登录在线分布");
  expect(host.querySelector('[aria-label="2026-11-11 · 登录在线峰值 0"]')).not.toBeNull();
});
