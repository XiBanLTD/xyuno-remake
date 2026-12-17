// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { DateRangePicker, presetRange } from "@xinyuzhou/admin-ui/date-picker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("预设按北京时间自然日计算，跨月跨年边界正确", () => {
  const night = new Date("2026-12-01T17:00:00Z"); // 北京时间 12-02 01:00
  expect(presetRange("today", night)).toEqual({ from: "2026-12-02", to: "2026-12-02" });
  expect(presetRange("yesterday", night)).toEqual({ from: "2026-12-01", to: "2026-12-01" });
  expect(presetRange("last7", night)).toEqual({ from: "2026-11-26", to: "2026-12-02" });
  expect(presetRange("last30", night)).toEqual({ from: "2026-11-03", to: "2026-12-02" });
  expect(presetRange("thisMonth", night)).toEqual({ from: "2026-12-01", to: "2026-12-02" });
  expect(presetRange("lastMonth", night)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  expect(presetRange("today", new Date("2026-12-31T15:59:00Z"))).toEqual({ from: "2026-12-31", to: "2026-12-31" });
  expect(presetRange("lastMonth", new Date("2026-12-31T16:00:00Z"))).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  expect(presetRange("lastMonth", new Date("2026-03-01T00:00:00Z"))).toEqual({ from: "2026-02-01", to: "2026-02-28" });
});

test("超出跨度或边界的预设不可选，选择预设一次报告起止两端", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onChange = vi.fn();
  const today = presetRange("today").to;
  await act(async () => root.render(<DateRangePicker label="统计日期" value={{ from: today, to: today }} max={today} maxDays={7} onChange={onChange} />));
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="统计日期快捷范围"]')!;
  const disabled = [...select.options].filter(option => option.disabled).map(option => option.value);
  expect(disabled).toContain("last30");
  expect(disabled).not.toContain("last7");
  await act(async () => { select.value = "last7"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(onChange).toHaveBeenLastCalledWith(presetRange("last7"));
  expect(host.querySelector('[role="group"][aria-label="统计日期"]')).not.toBeNull();
  act(() => root.unmount());
  host.remove();
});
