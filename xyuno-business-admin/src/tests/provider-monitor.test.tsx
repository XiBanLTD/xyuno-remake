// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProviderMonitor } from "../live/domains/billing/provider-monitor";

it("保留未知渠道和缺失 Token，按实际执行渠道查看明细", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const select = vi.fn();
  const data = {by_channel: [
    {key: "lingxin", request_count: "2", total_tokens: null, coverage_pct: "0", pending_reconcile_count: "1"},
    {key: "unknown", request_count: "1"},
  ]};
  try {
    await act(async () => root.render(<ProviderMonitor data={data} select={select} />));
    const cards = [...host.querySelectorAll("article")];
    expect(cards).toHaveLength(5);
    expect(cards.find(el => el.textContent?.includes("Kimi"))?.textContent).toContain("无调用记录");
    const lingxin = cards.find(el => el.textContent?.includes("阿里灵芯"))!;
    expect(lingxin.textContent).toContain("— / —");
    await act(async () => lingxin.querySelector("button")!.click());
    expect(select).toHaveBeenCalledWith("lingxin");
    await act(async () => root.render(<ProviderMonitor data={data} select={select} channel="lingxin" />));
    expect(host.querySelectorAll("article")).toHaveLength(1);
    await act(async () => host.querySelector("button")!.click());
    expect(select).toHaveBeenLastCalledWith();
  } finally {
    await act(async () => root.unmount());
  }
});
