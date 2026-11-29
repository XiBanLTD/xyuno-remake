// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { dailyMetricPoints, KpiDailyBars } from "@/live/kpi-daily-bars";

const at = (time: string) => Date.parse(time);

test("calendar slots use Shanghai period dates, cap at seven and retain absent/null days", () => {
  const samples = [
    {day:"2026-11-01",dau:999},
    {day:"2026-11-07",dau:0},
    {day:"2026-11-08",dau:null},
    {day:"2026-11-09",dau:4},
    {day:"2026-11-11",dau:777},
  ];
  const points = dailyMetricPoints(samples,"dau",at("2026-11-01T00:00:00+08:00"),at("2026-11-10T23:59:59+08:00"));
  expect(points.map(point=>point.day)).toEqual(["2026-11-04","2026-11-05","2026-11-06","2026-11-07","2026-11-08","2026-11-09","2026-11-10"]);
  expect(points.map(point=>point.value)).toEqual([null,null,null,0,null,4,null]);
  expect(dailyMetricPoints(samples,"dau",at("2026-11-08T16:00:00Z"),at("2026-11-08T17:00:00Z")))
    .toEqual([{day:"2026-11-09",value:4}]);
});

test("zero-only series is an actual chart; missing series remains an empty state", () => {
  const props = {label:"DAU",field:"dau",start:at("2026-11-07T00:00:00+08:00"),end:at("2026-11-07T23:59:59+08:00"),format:(value:number|null)=>String(value),unit:"人"};
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<KpiDailyBars {...props} samples={[{day:"2026-11-07",dau:0}]} />);
  expect(host.querySelector(".overview-mini-zero")).not.toBeNull();
  expect(host.querySelector(".overview-mini-bar")).toBeNull();
  expect(host.querySelector('[data-day="2026-11-07"]')?.getAttribute("aria-label")).toContain("2026-11-07：0 人");
  host.innerHTML = renderToStaticMarkup(<KpiDailyBars {...props} samples={[{day:"2026-11-07",dau:null}]} />);
  expect(host.textContent).toBe("暂无逐日数据");
});

test("exclusive midnight end does not add a new empty day or discard the first day", () => {
  const points = dailyMetricPoints([{day:"2026-11-01",dau:1},{day:"2026-11-07",dau:7}], "dau",
    at("2026-11-01T00:00:00+08:00"), at("2026-11-08T00:00:00+08:00"));
  expect(points).toHaveLength(7);
  expect(points[0]).toEqual({day:"2026-11-01",value:1});
  expect(points.at(-1)).toEqual({day:"2026-11-07",value:7});
});

test("keyboard focus exposes only one day's compact tooltip and Escape closes it", async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<KpiDailyBars label="DAU" field="dau"
      samples={[{day:"2026-11-06",dau:761},{day:"2026-11-07",dau:0}]}
      start={at("2026-11-06T00:00:00+08:00")} end={at("2026-11-08T00:00:00+08:00")}
      format={value=>String(value)} unit="人" />));
    const days = host.querySelectorAll<HTMLButtonElement>(".overview-mini-day");
    expect(days).toHaveLength(2);
    await act(async () => days[0].focus());
    await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("11/06 · 761 人"));
    const tooltip = document.querySelector(".overview-mini-tooltip")!;
    expect(tooltip.getAttribute("data-metric")).toBe("dau");
    expect(tooltip.querySelector('[data-slot="tooltip-arrow"]')?.tagName.toLowerCase()).toBe("svg");
    await act(async () => days[1].focus());
    await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("11/07 · 0 人"));
    await act(async () => days[1].dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true})));
    await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')).toBeNull());
    expect(document.activeElement).toBe(days[1]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
