import '../../../xyuno-business-admin/src/tests/ui-controls'
// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ModulePage } from "../features/module-page";
import { modules } from "../app/modules";
import { AdminClient } from "../api/client";
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
const client = new AdminClient("/platform-api", "fixture");
client.request = request;
vi.mock("../api/session", () => ({
  useSession: () => ({ platform: client, control: client, bootstrap: { principal: { role: "superadmin" } } }),
}));
// Q14（D3 用户 2026-12-28 授权）：数据库检查页的搜索由服务端执行，页面显示的总数就是搜索结果的总数，而不是当前页的过滤结果。
it("searches the whole table on the server and shows the matching total", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const all = Array.from({ length: 120 }, (_, i) => ({ id: "a" + String(i + 1).padStart(3, "0"), name: "n" + i }));
  request.mockImplementation(async (path: string) => {
    const params = new URL(path, "http://fixture").searchParams, table = params.get("table");
    if (!table) return { store: "platform", tables: [{ id: "accounts", columns: ["id", "name"], filters: ["id", "name"], sortable: ["id"] }] };
    const q = (params.get("q") ?? "").toLowerCase(), offset = Number(params.get("offset")), limit = Number(params.get("limit"));
    const matched = all.filter(row => !q || row.id.includes(q) || row.name.includes(q));
    return { store: "platform", id: table, columns: ["id", "name"], items: matched.slice(offset, offset + limit + 1).slice(0, limit), total: matched.length, has_more: matched.length > offset + limit };
  });
  const lastPath = () => String(request.mock.calls.at(-1)![0]);
  const ids = () => Array.from(host.querySelectorAll("tbody tr"), row => row.children[1].textContent);
  try {
    await act(async () => root.render(<ModulePage module={modules.find(m => m.id === "database")!} />));
    const table = host.querySelector<HTMLSelectElement>('select[aria-label="数据表"]')!;
    await act(async () => { table.value = "accounts"; table.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(lastPath()).not.toContain("q=");
    expect(host.textContent).toContain("查询共 120 条");
    const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索记录"]')!;
    const calls = request.mock.calls.length;
    // 匹配的 a110–a119 都在第一页之外：搜索必须覆盖整张表，而不是已加载的当前页。
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setValue.call(search, "a11"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(request.mock.calls.length).toBe(calls);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    expect(lastPath()).toContain("q=a11");
    expect(lastPath()).toContain("offset=0");
    expect(ids()).toEqual(Array.from({ length: 10 }, (_, i) => "a" + (110 + i)));
    expect(host.textContent).toContain("查询共 10 条");
    expect(host.textContent).toContain("共 10 条匹配");
    expect(host.textContent).not.toContain("条已加载");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    request.mockReset();
    vi.unstubAllGlobals();
  }
});
