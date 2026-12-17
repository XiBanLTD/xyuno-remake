// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import { setSearch } from "./router-search-store";
vi.mock("@tanstack/react-router", () => import("./router-search-store"));
beforeEach(() => setSearch({}));
import { ModelPricesPage, ModelSignalDetails } from "../live/domains/billing/model-prices";
const state = vi.hoisted(() => ({ version: "v1", signals: { sample: {signal:"普通",total:0} } as Record<string,Record<string,unknown>> | undefined }));
vi.mock("../live/infra/target", async original => ({ ...await original<typeof import("../live/infra/target")>(), getActiveTarget: () => ({version:state.version}) }));
vi.mock("../live/infra/resource", () => ({ useResourceRead: () => ({ data: { routes:[{model:"sample",channel:"qwen"}], model_signals:state.signals }, refresh:vi.fn() }) }));
test("近期信号独立展示，缺失契约或v0不显示", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ModelPricesPage />));
    expect(host.textContent).toContain("近 10 分钟可用性");
    expect(host.textContent).toContain("普通");
    state.signals = undefined;
    await act(async () => root.render(<ModelPricesPage />));
    expect(host.textContent).not.toContain("近 10 分钟可用性");
    state.signals = {sample:{signal:"暂无数据",total:null}}; state.version = "v0";
    await act(async () => root.render(<ModelPricesPage />));
    expect(host.textContent).not.toContain("近 10 分钟可用性");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("详情保留零样本与不可用计数的区别，并分列故障超时限流", async () => {
  const host = document.createElement("div"); const root = createRoot(host);
  try {
    await act(async () => root.render(<ModelSignalDetails signal={{signal:"普通",total:7,failures:3,fault_count:1,timeout_count:1,rate_limited_count:1}} />));
    expect(host.textContent).toContain("请求样本7");
    expect(host.textContent).toContain("成功4");
    expect(host.textContent).toContain("上游故障1");
    expect(host.textContent).toContain("超时1");
    expect(host.textContent).toContain("限流1");
    expect(host.textContent).toContain("审核失败不计为模型故障");
    await act(async () => root.render(<ModelSignalDetails signal={{signal:"暂无数据",total:null}} />));
    expect(host.textContent).toContain("请求样本—");
    await act(async () => root.render(<ModelSignalDetails signal={{signal:"普通",total:0,failures:0}} />));
    expect(host.textContent).toContain("请求样本0");
  } finally { await act(async () => root.unmount()); }
});
