// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ModulePage } from "../features/module-page";
import { modules } from "../app/modules";

const { client } = vi.hoisted(() => ({
  client: { request: vi.fn<(path: string) => Promise<unknown>>() },
}));
vi.mock("../api/session", () => ({
  useSession: () => ({ platform: client, bootstrap: { principal: { role: "superadmin" } } }),
}));

it("isolates inspection column preferences by store and table and waits for real columns", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  const storageKey = "xyuno:service:table-columns:v1:database:platform:accounts";
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === storageKey ? JSON.stringify(["name"]) : null });
  client.request.mockImplementation(async path => {
    const params = new URL(path, "http://fixture").searchParams;
    const store = params.get("store"), table = params.get("table");
    const catalog = ["accounts", "devices"].map(id => ({ id, columns: ["id", "name"], filters: [] }));
    return table ? { store, id: table, columns: ["id", "name"], items: [{ id: "a", name: "账户" }] } : { store, tables: catalog };
  });
  async function select(label: string, value: string) {
    const field = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    await act(async () => { field.value = value; field.dispatchEvent(new Event("change", { bubbles: true })); });
  }
  const headers = () => Array.from(host.querySelectorAll("th")).map(el => el.textContent?.trim());
  try {
    await act(async () => root.render(<ModulePage module={modules.find(m => m.id === "database")!} />));
    expect(host.querySelector('button[aria-label="编辑列"]')).toBeNull();
    await select("数据表", "accounts");
    expect(headers()).toEqual(["序号", "id", "操作"]);
    const editor = host.querySelector('[aria-label="列表工具栏"] button[aria-label="编辑列"]')!;
    expect(editor.previousElementSibling?.textContent).toContain("刷新");
    expect(editor.textContent).toBe("");
    expect(editor.querySelector("svg")).not.toBeNull();
    await select("数据表", "devices");
    expect(headers()).toEqual(["序号", "id", "name", "操作"]);
    await select("数据来源", "upstream");
    expect(host.querySelector('button[aria-label="编辑列"]')).toBeNull();
    await select("数据表", "accounts");
    expect(headers()).toEqual(["序号", "id", "name", "操作"]);
  } finally {
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    host.remove();
    client.request.mockReset();
  }
});
