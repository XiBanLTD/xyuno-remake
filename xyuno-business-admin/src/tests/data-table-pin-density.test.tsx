// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DataTable, useTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Row = { id: string };
const columns: DataColumn<Row>[] = [
  { id: "name", header: "名称", cell: row => row.id },
  { id: "actions", header: "操作", fixed: true, cell: () => <button type="button">查看</button> },
];
function Sample({ cols = columns }: { cols?: DataColumn<Row>[] }) {
  const prefs = useTableColumns("business", "pin-density-sample", cols);
  return <DataTable columns={prefs.visibleColumns} sizing={prefs.sizing} rows={[{ id: "a" }]} rowKey={row => row.id} rowOffset={0} />;
}
const storage = new Map<string, string>();
beforeEach(() => vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) }));
afterEach(() => { document.body.innerHTML = ""; storage.clear(); vi.unstubAllGlobals(); });

test("末列行操作固定在行尾，保存的紧凑行高生效", async () => {
  localStorage.setItem("xyuno:business:table-density:v1:pin-density-sample", "compact");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<Sample />));
  expect(host.querySelector("table")?.dataset.density).toBe("compact");
  expect(host.querySelector("thead th:last-child")?.classList.contains("admin-pinned-end")).toBe(true);
  expect(host.querySelector("tbody td:last-child")?.classList.contains("admin-pinned-end")).toBe(true);
  expect(host.querySelectorAll(".admin-pinned-end")).toHaveLength(2);
  act(() => root.unmount());
});

test("操作列不在末尾时不固定，默认标准行高", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<Sample cols={[columns[1], columns[0]]} />));
  expect(host.querySelector("table")?.dataset.density).toBeUndefined();
  expect(host.querySelector(".admin-pinned-end")).toBeNull();
  act(() => root.unmount());
});
