// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import { setSearch } from "./router-search-store";
vi.mock("@tanstack/react-router", () => import("./router-search-store"));
beforeEach(() => setSearch({}));
import { ModelPricesPage } from "../live/domains/billing/model-prices";

const submit = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("../live/infra/api", async original => ({
  ...await original<typeof import("../live/infra/api")>(), adminRequest: submit,
}));
vi.mock("../live/infra/resource", async original => ({
  ...await original<typeof import("../live/infra/resource")>(),
  useResourceRead: () => ({
    data: {
      routes: [
        { model: "qwen3.7-plus", channel: "lingxin" }, { model: "other", channel: "qwen" },
        { model: "priced", channel: "deepseek" },
      ],
      prices: [{ model: "priced", mode: "tokens", revision: 7, enabled: true }],
    }, refresh: vi.fn(),
  }),
}));

test("新建售价选择未定价的接入模型，切换灵芯会纠正 Token 模式，保存正确版本", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const click = (text: string) => act(async () => {
    [...document.querySelectorAll("button")].find(el => el.textContent?.trim() === text)!.click();
  });
  const choices = () => [...document.querySelectorAll<HTMLSelectElement>("#live-action select")];
  const select = (index: number, value: string) => act(async () => {
    const el = choices()[index];
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  try {
    await act(async () => root.render(<ModelPricesPage />));
    await click("新建售价");
    expect([...choices()[0].options].map(o => o.text)).toEqual([
      "请选择接入渠道", "阿里灵芯", "阿里云百炼",
    ]);
    await click("提交");
    expect(submit).not.toHaveBeenCalled();
    expect(choices()[1].disabled).toBe(true);
    await select(0, "qwen");
    expect([...choices()[1].options].map(option => option.value)).toEqual(["__all", "other"]);
    await select(1, "other");
    await select(2, "tokens");
    await select(0, "lingxin");
    expect(choices()[1].value).toBe("__all");
    await select(1, "qwen3.7-plus");
    expect(choices()[2].value).toBe("per_success");
    expect([...choices()[2].options].map(o => o.value)).not.toContain("tokens");
    await click("取消");
    expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
    await click("继续编辑");
    expect(choices()[1].value).toBe("qwen3.7-plus");
    await click("提交");
    expect(submit).toHaveBeenCalledWith("", "product/prices", "POST",
      expect.objectContaining({ model: "qwen3.7-plus", mode: "per_success", revision: 0 }), expect.any(String));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click("编辑售价");
    expect(choices()[0].value).toBe("deepseek");
    expect(choices()[0].disabled).toBe(true);
    expect(choices()[1].disabled).toBe(true);
    await click("提交");
    expect(submit).toHaveBeenLastCalledWith("", "product/prices", "POST",
      expect.objectContaining({ model: "priced", mode: "tokens", revision: 7 }), expect.any(String));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
