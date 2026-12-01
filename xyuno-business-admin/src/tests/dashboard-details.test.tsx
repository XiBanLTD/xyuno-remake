// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GuardedDialog } from "@/components/shared/dialog";
import { WorkMetrics } from "@/live/domains/analytics/dashboard-details";

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

test("只读作品详情先聚焦标题，指标说明仍支持聚焦、点击和 Esc，重新打开不残留说明", async () => {
  const close = vi.fn();
  const render = async () => {
    await act(async () => root.render(<GuardedDialog title="作品详情" initialFocus="title" onClose={close}>
      <WorkMetrics work={{ id: "work-1", name: "凌澈", read_count: 3 }} />
    </GuardedDialog>));
  };
  await render();
  expect(document.activeElement?.textContent).toBe("作品详情");
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  const help = document.querySelector<HTMLButtonElement>('[aria-label="阅读次数的指标说明"]')!;
  await act(async () => help.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("阅读次数");
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(help.getAttribute("aria-expanded")).toBe("false");
  expect(close).not.toHaveBeenCalled();
  await act(async () => help.click());
  expect(help.getAttribute("aria-expanded")).toBe("true");
  await act(async () => help.click());
  expect(help.getAttribute("aria-expanded")).toBe("false");
  await act(async () => root.render(null));
  await render();
  expect(document.activeElement?.textContent).toBe("作品详情");
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(close).toHaveBeenCalledOnce();
});

test("编辑弹窗保留默认的首个输入焦点", async () => {
  await act(async () => root.render(<GuardedDialog title="编辑作品" onClose={() => {}}>
    <input aria-label="作品名" defaultValue="凌澈" />
  </GuardedDialog>));
  expect(document.activeElement?.getAttribute("aria-label")).toBe("作品名");
});
