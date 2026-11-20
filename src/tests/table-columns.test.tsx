// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { DataTable, useTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";

const columns: DataColumn<string>[] = [
  {id:"name", header:"名称", cell: row => row},
  {id:"state", label:"状态", header:<b>状态说明</b>, cell: () => "可用"},
  {id:"action", fixed:true, header:"操作", cell: () => "查看"},
];
function Example({id = "accounts", app = "business", fields = columns, offset, rows = ["甲", "乙"], loading = false}: {
  id?:string; app?:"business"|"service"; fields?:DataColumn<string>[]; offset?:number; rows?:string[]; loading?:boolean;
}) {
  const prefs = useTableColumns(app, id, fields);
  return <>{prefs.editor}<DataTable rows={rows} columns={prefs.visibleColumns} sizing={prefs.sizing} rowKey={row => row}
    rowOffset={offset} empty="没有数据" loading={loading && "正在读取"} /></>;
}
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true, PointerEvent:MouseEvent, ResizeObserver:class {
    observe() {} unobserve() {} disconnect() {}
  }});
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();});
const headers = () => Array.from(host.querySelectorAll("th"), th => th.textContent);
const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label)!;
const box = (label: string) => [...document.querySelectorAll("label")].find(l => l.textContent === label)!.querySelector("input")!;
const click = (el: HTMLElement) => act(async () => el.click());

test("编辑立即显示，重开、重新进入保留，同名表按应用隔离，新列默认显示", async () => {
  await act(async () => root.render(<Example offset={0}/>));
  await click(button("编辑列"));
  await click(box("状态"));
  expect(headers()).toEqual(["序号","名称","操作"]);
  expect(box("名称").disabled).toBe(true);
  expect(box("操作").disabled).toBe(true);
  await click(button("编辑列"));
  await click(button("编辑列"));
  expect(box("状态").checked).toBe(false);
  await act(async () => root.render(<Example key="another-app" app="service" offset={0}/>));
  expect(headers()).toContain("状态说明");
  await act(async () => root.render(<Example key="another-table" id="invites" offset={0}/>));
  expect(headers()).toContain("状态说明");
  await act(async () => root.render(<Example key="reenter" offset={0} fields={[...columns,{id:"time",header:"时间",cell:()=>"今天"}]}/>));
  expect(headers()).toEqual(["序号","名称","操作","时间"]);
  await click(button("编辑列")); await click(button("恢复默认"));
  expect(headers()).toContain("状态说明");
});

test("选择列在序号之前，表头与单元格顺序一致", async () => {
  const selection: DataColumn<string> = {
    id: "pick", kind: "selection", fixed: true, header: "选择",
    cell: row => <input type="checkbox" aria-label={"选择 " + row} />,
  };
  await act(async () => root.render(<Example fields={[...columns, selection]} offset={10}/>));
  expect(headers()).toEqual(["选择","序号","名称","状态说明","操作"]);
  const cells = host.querySelectorAll("tbody tr:first-child td");
  expect(cells[0].querySelector("input")?.getAttribute("aria-label")).toBe("选择 甲");
  expect(Array.from(cells).slice(1).map(cell => cell.textContent)).toEqual(["11","甲","可用","查看"]);
  await click(button("编辑列"));
  expect(box("选择").disabled).toBe(true);
});

test("行号使用当前页偏移，无法确定页码时只编号当前页，加载和空状态不产生空行", async () => {
  await act(async () => root.render(<Example offset={10}/>));
  expect(Array.from(host.querySelectorAll("tbody tr"), tr => tr.querySelector("td")?.textContent)).toEqual(["11","12"]);
  await act(async () => root.render(<Example/>));
  expect(headers()[0]).toBe("本页序号");
  expect(host.querySelector("td")?.textContent).toBe("1");
  await act(async () => root.render(<Example loading offset={0}/>));
  expect(host.textContent).toContain("正在读取"); expect(host.querySelector("td")).toBeNull();
  await act(async () => root.render(<Example rows={[]} offset={0}/>));
  expect(host.textContent).toContain("没有数据"); expect(host.querySelector("td")).toBeNull();
});

test("丢弃过期列，保留至少一列，损坏或不可写存储显示明确状态", async () => {
  const key = "xyuno:business:table-columns:v1:accounts";
  localStorage.setItem(key, JSON.stringify(["name","state","action","obsolete"]));
  await act(async () => root.render(<Example offset={0}/>));
  expect(headers()).toEqual(["序号","名称","操作"]);
  localStorage.setItem(key, "{");
  await act(async () => root.render(<Example key="bad-data" offset={0}/>));
  await click(button("编辑列"));
  expect(document.querySelector('[role="status"]')?.textContent).toContain("格式无效");
  vi.spyOn(window.localStorage,"setItem").mockImplementation(() => { throw new DOMException("Blocked","SecurityError"); });
  await click(box("状态"));
  expect(headers()).not.toContain("状态说明");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("未能保存");
});

test("拖动列宽可跨刷新保留，隐藏列、其他表与恢复列宽各自独立", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const col = this.closest("table")?.querySelectorAll("col")[this instanceof HTMLTableCellElement ? this.cellIndex : 0];
    const width = parseFloat(col?.style.width ?? "") || 100;
    return {width, height: 40, x: 0, y: 0, left: 0, right: width, top: 0, bottom: 40, toJSON() {}};
  });
  const show = (key: string, id = "one") => act(async () => root.render(<Example key={key} id={id} offset={10}/>));
  const handle = (label: string) => host.querySelector<HTMLElement>(`[role="separator"][aria-label="${label}列宽"]`)!;
  const widths = () => Array.from(host.querySelectorAll("col"), col => col.style.width);
  const pointer = (el: HTMLElement, name: string, x: number) => act(async () => {
    el.dispatchEvent(Object.assign(new MouseEvent(name, {bubbles:true, clientX:x}), {pointerId:1}));
  });

  await show("initial");
  const grip = handle("状态");
  Object.assign(grip, {setPointerCapture: vi.fn(), releasePointerCapture: vi.fn()});
  await pointer(grip, "pointerdown", 100);
  await pointer(grip, "pointermove", 165);
  expect(widths()).toEqual(["100px", "100px", "165px", ""]);
  expect(host.querySelector("table")!.style.minWidth).toBe("100%");
  await pointer(grip, "pointerup", 165);
  expect(JSON.parse(localStorage.getItem("xyuno:business:table-widths:v1:one")!)).toEqual({state:165});
  await pointer(grip, "pointerdown", 165);
  await pointer(grip, "pointermove", 199);
  await pointer(grip, "pointercancel", 199);
  expect(widths()[2]).toBe("165px");

  await show("remount");
  expect(widths()[2]).toBe("165px");
  await click(button("编辑列")); await click(box("状态"));
  expect(handle("状态")).toBeNull();
  await click(box("状态")); await click(button("编辑列"));
  expect(widths()[2]).toBe("165px");
  await show("another-table", "two");
  expect(widths()).toEqual([]);
  await show("back");
  const keyboard = (el: HTMLElement, key: string) => act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", {bubbles:true, key}));
  });
  await keyboard(handle("名称"), "ArrowRight");
  expect(widths()[1]).toBe("108px");
  await act(async () => handle("状态").dispatchEvent(new MouseEvent("dblclick", {bubbles:true})));
  expect(widths()).toEqual(["100px","108px","100px",""]);
  await keyboard(handle("操作"), "ArrowLeft");
  expect(widths()).toEqual(["100px","108px","","92px"]);
  await click(button("编辑列")); await click(box("状态")); await click(button("恢复默认列宽"));
  expect(widths()).toEqual([]);
  expect(headers()).toEqual(["序号","名称","操作"]);
  expect(localStorage.getItem("xyuno:business:table-widths:v1:one")).toBeNull();
});
