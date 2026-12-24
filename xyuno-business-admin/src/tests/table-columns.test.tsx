// @vitest-environment jsdom
import { checked } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { Checkbox, DataTable, useTableColumns, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";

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
const box = (label: string) => [...document.querySelectorAll("label")].find(l => l.textContent === label)!.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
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
  expect(checked(box("状态"))).toBe(false);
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
    cell: row => <Checkbox aria-label={"选择 " + row} />,
  };
  await act(async () => root.render(<Example fields={[...columns, selection]} offset={10}/>));
  expect(headers()).toEqual(["选择","序号","名称","状态说明","操作"]);
  const cells = host.querySelectorAll("tbody tr:first-child td");
  expect(cells[0].querySelector('[role="checkbox"]')?.getAttribute("aria-label")).toBe("选择 甲");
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
  expect(widths()).toEqual(["100px","100px","100px",""]);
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
  expect(widths()).toEqual(["100px","100px",""]);
  expect(headers()).toEqual(["序号","名称","操作"]);
  expect(localStorage.getItem("xyuno:business:table-widths:v1:one")).toBeNull();
});

test("服务端排序加载和重挂载保留当前列宽，更换容器宽度后重新适配", async () => {
  let containerWidth = 600;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => containerWidth);
  let natural = [48, 200, 250, 102];
  vi.spyOn(HTMLTableCellElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLTableCellElement) {
    return { width: natural[this.cellIndex] } as DOMRect;
  });
  const fields: DataColumn<string>[] = [{ id: "name", header: "名称", cell: row => row, sortable: true }, ...columns.slice(1)];
  let sort: TableSort = null;
  function Sorted({ rows }: { rows: string[] }) {
    const prefs = useTableColumns("business", "sorted-width-regression", fields);
    return <DataTable sizing={prefs.sizing} columns={fields} rows={rows} rowKey={row => row}
      sorting={{value: sort, onChange: next => { sort = next; }}} rowOffset={0} />;
  }
  const render = (rows: string[]) => act(async () => root.render(<Sorted rows={rows} />));
  const widths = () => Array.from(host.querySelectorAll("col"), col => col.style.width);
  await render([]);
  expect(widths()).toEqual([]);
  await render(["甲", "乙"]);
  const initial = widths();
  expect(initial).toEqual(["48px", "200px", "250px", ""]);
  await click(button("名称：升序排列"));
  expect(sort).toEqual({columnId: "name", direction: "asc"});
  natural = [48, 400, 50, 102];
  await render([]);
  expect(widths()).toEqual(initial);
  await act(async () => root.render(null));
  await render(["长".repeat(40)]);
  expect(widths()).toEqual(initial);
  expect(host.querySelector("table")!.style.tableLayout).toBe("fixed");
  expect(localStorage.getItem("xyuno:business:table-widths:v1:sorted-width-regression")).toBeNull();
  await click(button("名称：降序排列"));
  await render(["短"]);
  expect(widths()).toEqual(initial);
  await click(button("名称：恢复默认顺序"));
  await render(["甲", "乙"]);
  expect(widths()).toEqual(initial);
  await act(async () => root.render(null));
  containerWidth = 800;
  natural = [48, 450, 200, 102];
  await render(["较宽的页面"]);
  expect(widths()).toEqual(["48px", "450px", "200px", ""]);
});

test("最近活跃从首屏采用紧凑宽度，忽略该列旧宽度并保留新版拖宽及其他偏好", async () => {
  const fields: DataColumn<string>[] = [
    {id:"name",header:"账号",cell:row=>row},
    {id:"last_active_at",header:"最近活跃",defaultWidth:176,cell:()=>"2026/11/18 14:35:42"},
    {id:"online_ms",header:"累计在线",defaultWidth:128,cell:()=>"1234 小时 56 分钟"},
  ];
  const key = "xyuno:business:table-widths:v1:compact";
  localStorage.setItem(key, JSON.stringify({last_active_at:293,name:180,online_ms:194}));
  const show = (rows:string[]) => act(async()=>root.render(<Example id="compact" fields={fields} rows={rows}/>));
  const dateColumn = () => host.querySelectorAll("col")[2].style.width;
  await show([]);
  expect(dateColumn()).toBe("176px");
  expect(host.querySelectorAll("col")[3].style.width).toBe("128px");
  vi.spyOn(HTMLTableCellElement.prototype,"getBoundingClientRect").mockImplementation(function(this:HTMLTableCellElement) {
    const col = this.closest("table")?.querySelectorAll("col")[this.cellIndex];
    return {width:parseFloat(col?.style.width ?? "") || 100} as DOMRect;
  });
  await show(["甲"]);
  expect(dateColumn()).toBe("176px");
  expect(host.querySelectorAll("col")[3].style.width).toBe("128px");
  const grip=host.querySelector<HTMLElement>('[aria-label="最近活跃列宽"]')!;
  await act(async()=>grip.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true})));
  expect(dateColumn()).toBe("184px");
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({name:180,"last_active_at@176":184});
});


test("页面默认隐藏列与初始勾选同步，显式全选可保存，恢复默认按当前页配置", async () => {
  function Defaults({ id = "default-one", hidden = ["state"] }: { id?: string; hidden?: string[] }) {
    const prefs = useTableColumns("business", id, columns, { hidden });
    return <>{prefs.editor}<DataTable columns={prefs.visibleColumns} sizing={prefs.sizing} rows={["甲"]} rowKey={r => r} rowOffset={0} /></>;
  }
  await act(async () => root.render(<Defaults />));
  expect(headers()).toEqual(["序号", "名称", "操作"]);
  expect(localStorage.getItem("xyuno:business:table-columns:v1:default-one")).toBeNull();
  await click(button("编辑列"));
  expect(checked(box("状态"))).toBe(false);
  await click(box("状态"));
  expect(headers()).toEqual(["序号", "名称", "状态说明", "操作"]);
  expect(localStorage.getItem("xyuno:business:table-columns:v1:default-one")).toBe("[]");
  await act(async () => root.render(<Defaults key="remount" />));
  expect(headers()).toContain("状态说明");
  await click(button("编辑列"));
  await click(button("恢复默认"));
  expect(headers()).toEqual(["序号", "名称", "操作"]);
  expect(checked(box("状态"))).toBe(false);
  expect(localStorage.getItem("xyuno:business:table-columns:v1:default-one")).toBeNull();
  await act(async () => root.render(<Defaults id="default-two" hidden={["name"]} />));
  expect(headers()).toEqual(["序号", "状态说明", "操作"]);
});

test("表头拖动和键盘仅调整临时列顺序，单元格同步，隐藏重显、排序与列宽独立", async () => {
  const fields: DataColumn<string>[] = [
    { id:"name", header:"名称", cell: row => row, sortable: true },
    ...columns.slice(1),
    {id:"extra",header:"时间",cell:()=>"今天"},
  ];
  let sort: TableSort = null;
  function Ordered({ id = "reorder" }: { id?: string }) {
    const prefs = useTableColumns("business", id, fields);
    return <>{prefs.editor}<DataTable columns={prefs.visibleColumns} sizing={prefs.sizing}
      rows={["甲"]} rowKey={r=>r} rowOffset={0} sorting={{value:sort,onChange:next=>{sort=next;}}} /></>;
  }
  const th = (text: string) => [...host.querySelectorAll("th")].find(el => el.textContent === text)!;
  const keyboard = (el: HTMLElement, key: string) => act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, bubbles: true }));
  });
  await act(async()=>root.render(<Ordered />));
  expect(th("序号").draggable).toBe(false);
  expect(th("操作").draggable).toBe(false);
  const transfer = {effectAllowed:"",dropEffect:"",setData:vi.fn(),setDragImage:vi.fn()};
  const drag = (el:HTMLElement,type:string) => act(async()=> {
    el.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),{dataTransfer:transfer}));
  });
  await drag(th("名称"),"dragstart");
  await drag(th("状态说明"),"dragover");
  await drag(th("状态说明"),"drop");
  expect(headers()).toEqual(["序号","状态说明","名称","操作","时间"]);
  expect([...host.querySelectorAll("td")].map(td=>td.textContent)).toEqual(["1","可用","甲","查看","今天"]);
  await keyboard(th("名称"),"ArrowRight");
  expect(headers()).toEqual(["序号","状态说明","时间","操作","名称"]);
  await click(button("名称：升序排列"));
  expect(sort).toEqual({columnId:"name",direction:"asc"});
  await click(button("编辑列"));
  await click(box("状态"));
  expect(headers()).toEqual(["序号","时间","操作","名称"]);
  await click(box("状态"));
  expect(headers()).toEqual(["序号","状态说明","时间","操作","名称"]);
  await click(button("恢复默认"));
  expect(headers()).toEqual(["序号","状态说明","时间","操作","名称"]);
  await act(async()=>root.render(<Ordered key="new-visit" />));
  expect(headers()).toEqual(["序号","名称","状态说明","操作","时间"]);
  expect(localStorage.getItem("xyuno:business:table-widths:v1:reorder")).toBeNull();
  await keyboard(th("名称"),"ArrowRight");
  await act(async()=>root.render(<Ordered id="other-table" />));
  expect(headers()).toEqual(["序号","名称","状态说明","操作","时间"]);
});


test("列设置只在操作表头右侧显示，无操作列时使用最右表头且点击不触发行排序", async () => {
  let sort: TableSort = null;
  function HeaderEditor({ actions = true }: { actions?: boolean }) {
    const fields: DataColumn<string>[] = [
      {id:"name",header:"名称",sortable:true,cell:r=>r},
      ...(actions ? [{id:"actions",header:"操作",fixed:true,cell:()=>"查看"}] : []),
    ];
    const prefs = useTableColumns("business", "header-editor", fields);
    return <DataTable columnEditor={prefs.editor} columns={prefs.visibleColumns} sizing={prefs.sizing}
      rows={["甲"]} rowKey={r=>r} rowOffset={0} sorting={{value:sort,onChange:next=>{sort=next;}}} />;
  }
  await act(async()=>root.render(<HeaderEditor />));
  expect(host.querySelectorAll('[aria-label="编辑列"]')).toHaveLength(1);
  const trigger=button("编辑列");
  expect(trigger.closest("th")?.textContent).toBe("操作");
  expect(trigger.closest("th")?.draggable).toBe(false);
  await click(trigger);
  expect(document.querySelector('[data-radix-popper-content-wrapper]')).not.toBeNull();
  expect(sort).toBeNull();
  await click(button("编辑列"));
  await act(async()=>root.render(<HeaderEditor actions={false} />));
  expect(button("编辑列").closest("th")).toBe(host.querySelector("th:last-child"));
  const start = Object.assign(new Event("dragstart",{bubbles:true,cancelable:true}),{dataTransfer:{setData:vi.fn()}});
  await act(async()=>{button("编辑列").dispatchEvent(start);});
  expect(start.defaultPrevented).toBe(true);
  expect(sort).toBeNull();
});

test.each(["business", "service"] as const)("%s 隐藏末列后编辑弹层保持打开，恢复默认、Esc 关闭及重新打开可用", async app => {
  function HeaderEditor() {
    const prefs = useTableColumns(app, "moving-editor", columns.slice(0, 2));
    return <DataTable columnEditor={prefs.editor} columns={prefs.visibleColumns} sizing={prefs.sizing}
      rows={["甲"]} rowKey={r => r} rowOffset={0} />;
  }
  await act(async () => root.render(<HeaderEditor />));
  await click(button("编辑列"));
  await click(box("状态"));
  expect(headers()).toEqual(["序号", "名称"]);
  expect(checked(box("状态"))).toBe(false);
  await click(button("恢复默认"));
  expect(headers()).toEqual(["序号", "名称", "状态说明"]);
  expect(checked(box("状态"))).toBe(true);
  await act(async () => {
    box("状态").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  // Radix FocusScope 在 setTimeout(0) 中把焦点还给触发按钮，act 不会等待，负载下须轮询。
  await vi.waitFor(() => {
    expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull();
    expect(document.activeElement).toBe(button("编辑列"));
  }, { timeout: 5000 });
  await click(button("编辑列"));
  expect(checked(box("状态"))).toBe(true);
  await click(button("编辑列"));
  expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull();
});
