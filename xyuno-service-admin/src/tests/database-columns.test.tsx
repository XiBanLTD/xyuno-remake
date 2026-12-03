import '../../../xyuno-business-admin/src/tests/ui-controls'
// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ModulePage } from "../features/module-page";
import { modules } from "../app/modules";
import { invalidateReadSnapshots } from "@xinyuzhou/admin-ui";
import { AdminClient, ApiError } from "../api/client";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
const client = new AdminClient("/platform-api", "fixture");
client.request = request;
vi.mock("../api/session", () => ({
  useSession: () => ({ platform: client, control: client, bootstrap: { principal: { role: "superadmin" } } }),
}));

it("isolates inspection column preferences by store and table and waits for real columns", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  const storageKey = "xyuno:service:table-columns:v1:database:platform:accounts";
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === storageKey ? JSON.stringify(["name"]) : null });
  request.mockImplementation(async (path: string) => {
    const params = new URL(path, "http://fixture").searchParams;
    const store = params.get("store"), table = params.get("table");
    const catalog = ["accounts", "devices"].map(id => ({ id, columns: ["id", "name"], filters: [], sortable:["id","name"] }));
    const items = [{ id: 10, name: "甲" }, { id: 2, name: "乙" }, { id: 11, name: "丙" }];
    const order = params.get("sort");
    if (order) items.sort((a,b)=>(a.id-b.id)*(order==="id:asc"?1:-1));
    return table ? { store, id: table, columns: ["id", "name"], items } : { store, tables: catalog };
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
    const sort = () => host.querySelector<HTMLButtonElement>('button[aria-label^="字段 id："]')!;
    const requests = request.mock.calls.length;
    const ids = () => Array.from(host.querySelectorAll("tbody tr"), row => row.children[1].textContent);
    await act(async () => sort().click());
    expect(ids()).toEqual(["2", "10", "11"]);
    await act(async () => sort().click());
    expect(ids()).toEqual(["11", "10", "2"]);
    await act(async () => sort().click());
    expect(ids()).toEqual(["10", "2", "11"]);
    expect(client.request).toHaveBeenCalledTimes(requests + 3);
    const editor = host.querySelector('th:last-child button[aria-label="编辑列"]')!;
    expect(editor.closest("th")?.textContent).toBe("操作");
    expect(host.querySelector('[aria-label="列表工具栏"] button[aria-label="编辑列"]')).toBeNull();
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
    request.mockReset();
  }
});

it("reuses ordinary module rows on revisit but always rereads task state", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  invalidateReadSnapshots();
  const host = document.createElement('div'), root = createRoot(host);
  const render = (id: string) => act(async () => root.render(<ModulePage module={modules.find(m => m.id === id)!}/>));
  try {
    request.mockResolvedValueOnce({providers:[{id:'provider-a',name:'已有供应商'}]});
    await render('providers'); await act(async () => root.render(null));
    request.mockReturnValueOnce(new Promise(() => {}));
    await render('providers');
    expect(host.querySelector('tbody')?.textContent).toContain('已有供应商');
    await act(async () => root.render(null));
    request.mockResolvedValueOnce({items:[{id:'task-old',kind:'测试',task_status:'running'}]});
    await render('tasks'); await act(async () => root.render(null));
    request.mockReturnValueOnce(new Promise(() => {}));
    await render('tasks');
    expect(host.textContent).not.toContain('task-old');
  } finally { await act(async () => root.unmount()); request.mockReset(); vi.unstubAllGlobals(); }
});

it.each(['providers','tasks'])('notifies %s read failures once, keeps refreshed rows, and does not present an empty success', async id => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  invalidateReadSnapshots();
  vi.mocked(toast.error).mockClear();
  const host = document.createElement('div'), root = createRoot(host);
  document.body.append(host);
  const render = () => act(async () => root.render(<ModulePage module={modules.find(m => m.id === id)!}/>));
  const refresh = async () => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '刷新')!.click());
  request.mockRejectedValueOnce(new ApiError('列表请求中断',503));
  try {
    await render();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('暂无记录');
    expect(host.textContent).not.toContain('列表请求中断');
    expect(toast.error).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({[id === 'providers' ? 'providers' : 'items']:[{id:'retained-row',name:'保留记录',kind:'保留记录',task_status:'running'}]});
    await refresh();
    expect(host.querySelector('tbody')?.textContent).toContain('保留记录');
    request.mockRejectedValueOnce(new ApiError('列表刷新中断',503));
    await refresh();
    expect(host.querySelector('tbody')?.textContent).toContain('保留记录');
    expect(host.textContent).not.toContain('列表刷新中断');
    expect(toast.error).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount()); host.remove(); request.mockReset(); vi.unstubAllGlobals();
  }
});
