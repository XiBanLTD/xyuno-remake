// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { FilterFields } from "@/live/shared/lists/filter-fields";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });

function Sample({ initial = "" }: { initial?: string }) {
  const [tag, setTag] = useState(initial);
  return <FilterFields pinnedCount={1} items={[
    { id: "name", label: "名称", active: false, node: <input aria-label="名称" /> },
    { id: "tag", label: "标签", active: !!tag, onClear: () => setTag(""), node: <input aria-label="标签" value={tag} onChange={event => setTag(event.target.value)} /> },
  ]} />;
}
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text || item.getAttribute("aria-label") === text);

test("常用条件常驻，其余从添加条件加入并聚焦，移除后清空并回到添加条件", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<Sample />));
  expect(host.querySelector('[aria-label="名称"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="标签"]')).toBeNull();
  await act(async () => button("添加条件")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "标签")!.click());
  expect(document.activeElement).toBe(host.querySelector('[aria-label="标签"]'));
  expect(button("添加条件")).toBeUndefined();
  expect(button("移除条件：名称")).toBeUndefined();
  await act(async () => button("移除条件：标签")!.click());
  expect(host.querySelector('[aria-label="标签"]')).toBeNull();
  expect(document.activeElement).toBe(button("添加条件"));
  act(() => root.unmount());
  host.remove();
});

test("已有值的条件始终显示，不会被收进菜单", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<Sample initial="热门" />));
  expect(host.querySelector<HTMLInputElement>('[aria-label="标签"]')?.value).toBe("热门");
  expect(button("添加条件")).toBeUndefined();
  act(() => root.unmount());
  host.remove();
});
