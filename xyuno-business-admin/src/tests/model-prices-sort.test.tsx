import './ui-controls'
// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { ModelPricesPage } from "../live/domains/billing/model-prices";

vi.mock("../live/infra/resource", async importOriginal => ({
  ...await importOriginal<typeof import("../live/infra/resource")>(),
  useResourceRead: () => ({
    data: {
      routes: Array.from({ length: 26 }, (_, i) => ({ model: "model-" + (i + 1), channel: i === 25 ? "deepseek" : "qwen" })),
      items: [
        {model:"model-1",enabled:true,mode:"per_success",max_charge:"9007199254740993"},
        {model:"model-26",enabled:false,mode:"tokens",max_charge:"9007199254740992"},
      ],
    },
    refresh: vi.fn(),
  }),
}));

test("模型表头先排序再分页，切换方向回到首页，清除排序恢复原始顺序", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const models = () => Array.from(host.querySelectorAll("tbody tr"), row => row.children[1].textContent);
  try {
    await act(async () => root.render(<ModelPricesPage />));
    const initial = models();
    const sort = host.querySelector<HTMLButtonElement>('button[aria-label="公开模型：升序排列"]')!;
    await act(async () => sort.click());
    expect(models().slice(0, 3)).toEqual(["model-1", "model-2", "model-3"]);
    expect(sort.closest("th")!.getAttribute("aria-sort")).toBe("ascending");
    const next = Array.from(host.querySelectorAll("nav button")).find(button => button.textContent === "下一页") as HTMLButtonElement;
    await act(async () => next.click());
    expect(models()[0]).toBe("model-11");
    await act(async () => sort.click());
    expect(models()[0]).toBe("model-26");
    expect(models()).toHaveLength(10);
    expect(sort.closest("th")!.getAttribute("aria-sort")).toBe("descending");
    await act(async () => sort.click());
    expect(models()).toEqual(initial);
    expect(host.querySelector("th[aria-sort]")).toBeNull();
    expect(host.querySelector("th:last-child button.admin-table-sort")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

test("单次上限按精确整数排序，渠道和状态组合筛选可找回其他页的模型", async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const firstModel = () => host.querySelector("tbody tr")?.children[1].textContent;
  const toggle = async (field:string,label:string) => {
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0))});
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label^="筛选${field}，"]`)!.click());
    const box = [...document.querySelectorAll("label")].find(el => el.textContent === label)!.querySelector<HTMLElement>('[role="checkbox"]')!;
    await act(async () => box.click());
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label^="筛选${field}，"][aria-expanded="true"]`)?.click());
  };
  try {
    await act(async () => root.render(<ModelPricesPage/>));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="单次上限：升序排列"]')!.click());
    expect(firstModel()).toBe("model-26");
    await toggle("接入渠道","DeepSeek 官方");
    await toggle("售价状态","已停用");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(firstModel()).toBe("model-26");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("目录合并选定期间的历史模型，保留缺失 Token 并只对当前目录开放新售价", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    const summary = { by_model: [{key:"retired", request_count:"12", total_tokens:null}] };
    await act(async () => root.render(<ModelPricesPage embedded summary={summary} channel="deepseek" />));
    const list = [...host.querySelectorAll<HTMLTableRowElement>("tbody tr")];
    expect(list).toHaveLength(2);
    const retired = list.find(row => row.textContent?.includes("retired"))!;
    expect(retired.textContent).toContain("暂无路由");
    expect([...retired.cells].map(cell => cell.textContent)).toContain("12");
    expect(retired.textContent).toContain("仅历史记录");
    expect(retired.querySelector("button")).toBeNull();
    expect(list.find(row => row.textContent?.includes("model-26"))?.textContent).toContain("编辑");
  } finally { await act(async () => root.unmount()); }
});
