// @vitest-environment jsdom
import { act, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";

let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find(el => el.textContent?.trim() === text)!;
const day = (value: string) => document.querySelector<HTMLButtonElement>(`[data-day="${value}"]:not([data-outside]) button`)!;
const click = (el: HTMLElement) => act(async () => el.click());
const open = () => click(host.querySelector("button")!);

function Controlled(props: Partial<ComponentProps<typeof DatePicker>>) {
  const [value, setValue] = useState(props.value ?? "2026-11-15");
  return <DatePicker label="筛选日期" {...props} value={value} onChange={next => { changed(next); setValue(next); }} />;
}
const render = (props: Partial<ComponentProps<typeof DatePicker>> = {}) => act(async () => root.render(<Controlled {...props} />));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  changed.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("中文日历支持键盘、月导航、Esc 和清除，重新打开保留已选日期", async () => {
  await render();
  await open();
  expect(document.activeElement).toBe(day("2026-11-15"));
  await act(async () => day("2026-11-15").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(document.activeElement).toBe(day("2026-11-16"));
  await click(document.querySelector<HTMLButtonElement>('button[aria-label="前往下个月"]')!);
  expect(day("2026-12-15")).toBeTruthy();
  await click(day("2026-12-15"));
  expect(changed).toHaveBeenLastCalledWith("2026-12-15");
  expect(document.querySelector(".admin-calendar")).toBeNull();
  await open();
  expect(day("2026-12-15").closest("td")?.getAttribute("data-selected")).toBe("true");
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector(".admin-calendar")).toBeNull();
  await open();
  await click(button("清除"));
  expect(changed).toHaveBeenLastCalledWith("");
  expect(host.textContent).toContain("选择日期");
});

test("必选日期不能取消选中，日期范围和禁用状态有效", async () => {
  await render({ required: true, min: "2026-11-14", max: "2026-11-16" });
  await open();
  expect(button("清除")).toBeUndefined();
  expect(day("2026-11-13").disabled).toBe(true);
  expect(day("2026-11-17").disabled).toBe(true);
  await click(day("2026-11-15"));
  expect(changed).toHaveBeenLastCalledWith("2026-11-15");
  await render({ disabled: true });
  await open();
  expect(host.querySelector("button")!.disabled).toBe(true);
  expect(document.querySelector(".admin-calendar")).toBeNull();
});

test("可选日期再次选择同一天会清除", async () => {
  await render();
  await open();
  await click(day("2026-11-15"));
  expect(changed).toHaveBeenLastCalledWith("");
});

test("日期时间按本地字段原样提交，限制边界日时间，关闭未确定草稿不提交", async () => {
  await render({ withTime: true, value: "2026-11-15T08:30", min: "2026-11-15T09:00", max: "2026-11-16T10:00" });
  await open();
  expect(button("确定").disabled).toBe(true);
  const time = document.querySelector<HTMLInputElement>('input[type="time"]')!;
  expect(time.value).toBe("08:30");
  expect(time.min).toBe("09:00");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(time, "09:15");
    time.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button("确定").disabled).toBe(false);
  await click(button("确定"));
  expect(changed).toHaveBeenLastCalledWith("2026-11-15T09:15");
  await open();
  await click(day("2026-11-16"));
  expect(document.querySelector<HTMLInputElement>('input[type="time"]')!.max).toBe("10:00");
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(changed).toHaveBeenCalledTimes(1);
  await open();
  expect(day("2026-11-15").closest("td")?.getAttribute("data-selected")).toBe("true");
});
