// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { FailureReasons } from "@/live/domains/analytics/dashboard-details";

test("完整展示所有异常原因并支持排序，只有有原码的正数能查看明细", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onDetail = vi.fn();
  const items = [
    { label: "服务暂不可用", error_code: "upstream_unavailable", count: 4 },
    { label: "取消", error_code: "cancelled", count: 0 },
    { label: "未采集原因", error_code: "missing" },
    { label: "历史原因", count: 3 },
    { label: "空白错误码", error_code: "   ", count: 2 },
  ];
  try {
    await act(async () => root.render(<FailureReasons items={items} onDetail={onDetail} />));
    expect(host.querySelectorAll("dl button")).toHaveLength(1);
    expect(host.textContent).toContain("0 次");
    expect(host.textContent).toContain("未采集");
    expect(host.textContent).toContain("upstream_unavailable");
    expect(host.querySelector("details, table")).toBeNull();
    const labels = () => Array.from(host.querySelectorAll("dl dt"), label => label.textContent);
    expect(labels()).toEqual(items.map(item => item.label));
    await act(async () => host.querySelector<HTMLButtonElement>("dl button")!.click());
    expect(onDetail).toHaveBeenCalledWith(items[0]);
    const select = host.querySelector<HTMLSelectElement>('select[data-slot="select-native"]')!;
    await act(async () => {
      select.value = "count-asc";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(labels()).toEqual(["取消", "空白错误码", "历史原因", "服务暂不可用", "未采集原因"]);
    await act(async () => root.render(<FailureReasons items={items} />));
    expect(host.querySelector("dl button")).toBeNull();
    expect(host.querySelector("dl code")?.textContent).toBe("cancelled");
    await act(async () => root.render(<FailureReasons items={[]} onDetail={onDetail} />));
    expect(host.querySelector("button")).toBeNull();
    expect(host.textContent?.match(/所选时段内没有业务异常记录/g)).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
