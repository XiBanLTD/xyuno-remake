// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SecurityAuditSyncHealth } from "@/live/security-audit-sync-health";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ComposedChart: ({ data, accessibilityLayer, children }: { data: unknown[]; accessibilityLayer: boolean; children: React.ReactNode }) => <div data-points={JSON.stringify(data)} data-keyboard={String(accessibilityLayer)}>{children}</div>,
  Line: ({ type, connectNulls }: { type: string; connectNulls: boolean }) => <span data-curve={type} data-connect-nulls={String(connectNulls)} />,
  Bar: () => null, CartesianGrid: () => null, XAxis: () => null, YAxis: () => null,
  Tooltip: ({ formatter, labelFormatter }: { formatter: (value: unknown) => string[]; labelFormatter: (value: number) => string }) => <div data-null={JSON.stringify(formatter(null))} data-zero={JSON.stringify(formatter(0))} data-hour={labelFormatter(Date.parse("2026-12-01T16:00:00Z"))} />,
}));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test("缺少同步趋势显示真实空态，不补出零值小时", async () => {
  await act(async () => root.render(<SecurityAuditSyncHealth items={[]} />));
  expect(host.textContent).toContain("暂无同步量趋势数据");
  expect(host.querySelector("[data-points]")).toBeNull();
});
test("按同步时间展示已有小时，零值与缺数区分，支持键盘与北京时间悬停", async () => {
  const items = [{ bucket_start: "2026-12-01T16:00:00Z", synced_count: 0 }, { bucket_start: "2026-12-01T18:00:00Z", synced_count: null }, { bucket_start: "2026-12-01T19:00:00Z", synced_count: 12 }];
  await act(async () => root.render(<SecurityAuditSyncHealth items={items} />));
  const chart = host.querySelector("[data-points]")!;
  const points = JSON.parse(chart.getAttribute("data-points")!);
  expect(points.map((point: { synced_count: unknown }) => point.synced_count)).toEqual([0, null, 12]);
  expect(points.map((point: { timestamp: number }) => point.timestamp)).toEqual(items.map(item => Date.parse(item.bucket_start)));
  expect(chart.getAttribute("data-keyboard")).toBe("true");
  expect(host.querySelector("[data-curve]")?.getAttribute("data-curve")).toBe("monotone");
  expect(host.querySelector("[data-curve]")?.getAttribute("data-connect-nulls")).toBe("false");
  const tooltip = host.querySelector("[data-null]")!;
  expect(JSON.parse(tooltip.getAttribute("data-null")!)).toEqual(["暂无数据", "同步记录"]);
  expect(JSON.parse(tooltip.getAttribute("data-zero")!)).toEqual(["0 条", "同步记录"]);
  expect(tooltip.getAttribute("data-hour")).toBe("12/02 00:00–01:00 · 北京时间");
});
