// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import { SnapshotTimePicker, SnapshotRangePicker, emptySnapshotRange } from "../live/domains/analytics/snapshot-time-picker";
let host: HTMLDivElement, root: Root;
const changed = vi.fn();
const times = ["2026-11-27T15:00:00Z", "2026-11-27T16:00:00Z", "2026-11-27T17:00:00Z"];
function Controlled({hourly = false}: {hourly?: boolean}) {
  const [value, setValue] = useState("");
  return <SnapshotTimePicker times={times} value={value} hourly={hourly} label="登录在线" onChange={next => { changed(next); setValue(next); }} />;
}
const click = (el: HTMLElement) => act(async () => el.click());
const day = (value: string) => document.querySelector<HTMLButtonElement>(`[data-day="${value}"]:not([data-outside]) button`)!;
const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  changed.mockClear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test("calendar bounds and Shanghai dates map to original chart buckets; keyboard, clear and reopen work", async () => {
  await act(async () => root.render(<Controlled />));
  await click(trigger());
  expect(day("2026-11-26").disabled).toBe(true);
  expect(day("2026-11-29").disabled).toBe(true);
  await click(day("2026-11-28"));
  expect(changed).toHaveBeenLastCalledWith(times[1]);
  expect(trigger().textContent).toContain("2026-11-28");
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
  await click(trigger());
  await vi.waitFor(() => expect(document.activeElement).toBe(day("2026-11-28")));
  await act(async () => day("2026-11-28").dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowLeft",bubbles:true})));
  expect(document.activeElement).toBe(day("2026-11-27"));
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true})));
  expect(document.querySelector(".admin-calendar")).toBeNull();
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="清除登录在线"]')!);
  expect(changed).toHaveBeenLastCalledWith("");
  await click(trigger());
  expect(document.querySelector('[data-selected="true"]')).toBeNull();
});

test("hourly calendar restricts hours to the Shanghai day and retains external chart selection", async () => {
  await act(async () => root.render(<Controlled hourly />));
  expect(host.querySelector<HTMLSelectElement>("select")!.disabled).toBe(true);
  await click(trigger()); await click(day("2026-11-28"));
  let select = host.querySelector<HTMLSelectElement>("select")!;
  expect([...select.options].map(option => option.textContent)).toEqual(["选择小时", "00:00", "01:00"]);
  await act(async () => { select.value = times[2]; select.dispatchEvent(new Event("change", {bubbles:true})); });
  expect(changed).toHaveBeenLastCalledWith(times[2]);
  await click(trigger()); await click(day("2026-11-27"));
  expect(changed).toHaveBeenLastCalledWith(times[0]);
  await act(async () => root.render(<SnapshotTimePicker times={times} value={times[2]} hourly label="登录在线" onChange={changed} />));
  select = host.querySelector<HTMLSelectElement>("select")!;
  expect(trigger().textContent).toContain("2026-11-28");
  expect(select.value).toBe(times[2]);
});


test("range endpoints constrain reversed selections and choose the full end day; clear restores open bounds", async () => {
  function Range() {
    const [value, setValue] = useState(emptySnapshotRange);
    return <><SnapshotRangePicker times={times} value={value} hourly label="四图" onChange={setValue} /><output>{JSON.stringify(value)}</output></>;
  }
  await act(async () => root.render(<Range />));
  const pickers = () => host.querySelectorAll<HTMLButtonElement>(".snapshot-time-date");
  await click(pickers()[1]); await click(day("2026-11-28"));
  await vi.waitFor(() => expect(document.querySelector(".admin-calendar")).toBeNull());
  await vi.waitFor(() => expect(document.activeElement).toBe(pickers()[1]));
  expect(host.querySelector("output")!.textContent).toContain(times[2]);
  await click(pickers()[0]);
  await vi.waitFor(() => expect(day("2026-11-28")).not.toBeNull());
  await click(day("2026-11-28"));
  await vi.waitFor(() => expect(document.activeElement).toBe(pickers()[0]));
  expect(host.querySelector("output")!.textContent).toContain(times[1]);
  await click(pickers()[1]);
  expect(document.querySelector('[data-day="2026-11-27"] button:not([disabled])')).toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true})));
  await click(host.querySelector<HTMLButtonElement>('[aria-label="清除四图查看范围"]')!);
  expect(host.querySelector("output")!.textContent).toBe(JSON.stringify(emptySnapshotRange));
});
