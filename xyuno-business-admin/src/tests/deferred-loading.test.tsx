// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { DeferredLoading } from "@xinyuzhou/admin-ui";

test("快速读取不显示提示，慢读取显示，离开后不会补发提示", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const pending = <DeferredLoading><p role="status">正在读取…</p></DeferredLoading>;
  try {
    act(() => root.render(pending));
    act(() => vi.advanceTimersByTime(100));
    expect(host.textContent).toBe("");
    act(() => root.render(<div>列表</div>));
    act(() => vi.advanceTimersByTime(300));
    expect(host.textContent).toBe("列表");
    act(() => root.render(pending));
    expect(host.textContent).toBe("");
    act(() => vi.advanceTimersByTime(250));
    expect(host.querySelector('[role="status"]')?.textContent).toBe("正在读取…");
    act(() => root.render(<div role="alert">读取失败</div>));
    expect(host.textContent).toBe("读取失败");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
