// @vitest-environment jsdom
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorksCharts } from "@/live/domains/analytics/works-charts";
import type { Row } from "@/live/infra/api";

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 240));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function chooseWork(name: string) {
  await act(async () => host.querySelector('[aria-label="选择作品"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === name)!;
  expect(option).toBeTruthy();
  await act(async () => option.click());
}

test("排名独立取热度前十且不改明细顺序，默认第一名并可选择排名外的作品", async () => {
  const works: Row[] = Array.from({ length: 12 }, (_, i) => ({ id: `w-${i}`, name: `作品${i}`, heat: i, trend_7d: [] }));
  await act(async () => root.render(<WorksCharts works={works} />));
  const ranking = () => [...host.querySelectorAll<HTMLButtonElement>('ol[aria-label="作品热度排名"] button')];
  expect(ranking()).toHaveLength(10);
  expect(ranking()[0].getAttribute("aria-label")).toContain("作品11，热度 11");
  expect(ranking().at(-1)?.getAttribute("aria-label")).toContain("作品2，热度 2");
  expect(ranking()[0].getAttribute("aria-pressed")).toBe("true");
  expect(works[0].id).toBe("w-0");
  await chooseWork("作品0");
  expect(host.querySelector('[aria-label="选择作品"]')?.textContent).toContain("作品0");
  expect(ranking().every(button => button.getAttribute("aria-pressed") === "false")).toBe(true);
  await act(async () => ranking()[1].click());
  expect(host.querySelector('[aria-label="选择作品"]')?.textContent).toContain("作品10");
  await act(async () => root.render(<WorksCharts works={[{ id: "new", name: "新筛选作品", heat: 2 }]} />));
  expect(host.querySelector('[aria-label="选择作品"]')?.textContent).toContain("新筛选作品");
});

test("沿用实际记录日期，零值与缺失值分开，空作品不生成趋势", async () => {
  await act(async () => root.render(<WorksCharts works={[{ id: "recorded", name: "有记录作品", heat: 3, trend_7d: [
    { day: "2026-11-20", conversation_turns: 0, likes: null, collections: 2 },
    { day: "2026-11-23", conversation_turns: 5, likes: 1, collections: 0 },
  ] }, { id: "empty", name: "无记录作品", heat: 1 }]} />));
  expect(host.textContent).toContain("固定展示近 7 天，不随上方统计周期切换");
  expect(host.textContent).toContain("仅比较本次查询返回的作品");
  const time = host.querySelector('[role="combobox"]:not([aria-label="选择作品"])')!;
  await chooseSelect(time, "2026-11-20");
  expect(host.querySelector("dl")?.textContent).toContain("对话轮次0 轮点赞无记录收藏2 次");
  expect(host.querySelectorAll('svg rect[cursor="pointer"]')).toHaveLength(2);
  await chooseWork("无记录作品");
  expect(host.textContent).toContain("该作品近 7 天暂无互动记录");
  expect(host.querySelector(".recharts-surface")).toBeNull();
});

test("无候选作品时展示两个真实空态", async () => {
  await act(async () => root.render(<WorksCharts works={[]} />));
  expect(host.textContent).toContain("暂无符合条件的作品");
  expect(host.textContent).toContain("暂无可查看趋势的作品");
  expect(host.querySelector('[aria-label="选择作品"]')).toBeNull();
  expect(host.querySelector("svg")).toBeNull();
});
