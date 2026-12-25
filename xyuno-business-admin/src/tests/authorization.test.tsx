// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuthorizationDialog, triState } from "@xinyuzhou/admin-ui/communication";
import { ApiError, type AdminClient } from "@xinyuzhou/admin-ui/communication/client";
let host: HTMLDivElement, root: Root;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
const api = (id: string, direction: string, module: string, name: string, path: string, methods = ["GET"]) => ({ id, direction, module, name, methods, path });
const catalog = [
  api("b2c.accounts.list", "business-to-client", "账号管理", "读取客户账号列表", "/internal/v1/business-admin/product/accounts"),
  api("b2c.accounts.export", "business-to-client", "账号管理", "导出客户账号", "/internal/v1/business-admin/product/accounts/export"),
  api("b2c.accounts.create", "business-to-client", "账号管理", "创建客户账号", "/internal/v1/business-admin/product/accounts/create", ["POST"]),
  api("b2c.prices", "business-to-client", "计费与价格", "读取与配置模型价格", "/internal/v1/business-admin/product/prices", ["GET", "POST"]),
  api("c2b.case.events", "client-to-business", "案卷与审核", "上报案卷事件", "/internal/v1/case-events", ["POST"]),
  api("c2b.ingest.entities", "client-to-business", "用户数据", "上报用户摘要与统计", "/internal/v1/ingest/entities", ["POST"]),
];
const state = (direction: string, name: string, over: Record<string, unknown> = {}) => ({ direction, name, configured: false, state: "default", revision: 0,
  allowed: catalog.filter(item => item.direction === direction).map(item => item.id), updated_by: null, updated_at: null, connected: true, ...over });
const payload = (over: Record<string, Record<string, unknown>> = {}) => ({ environment: "default", catalog, directions: {
  "business-to-client": state("business-to-client", "Admin → Client", over["business-to-client"]),
  "client-to-business": state("client-to-business", "Client → Admin", over["client-to-business"]) } });
type Call = { path: string; body?: unknown };
function fake(handler: (call: Call, calls: Call[]) => unknown) {
  const calls: Call[] = [];
  const request = vi.fn(async (path: string, body?: unknown) => { const call = { path, body }; calls.push(call); return handler(call, calls); });
  return { client: { request } as unknown as AdminClient, calls };
}
const tick = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const box = (label: string) => document.querySelector<HTMLButtonElement>(`[role="checkbox"][aria-label="${label}"]`)!;
const button = (label: string) => [...document.querySelectorAll("button")].find(item => item.textContent?.includes(label))!;
async function open(client: AdminClient, onApplied = vi.fn()) {
  await act(async () => root.render(<AuthorizationDialog client={client} clientId="c1" address="10.0.0.1:19443" onClose={() => {}} onApplied={onApplied} pollMs={5} />));
  await tick();
  return onApplied;
}
test("tri-state: all, some and none are told apart", () => {
  const selected = new Set(["a", "b"]);
  expect(triState(["a", "b"], selected)).toBe(true);
  expect(triState(["a", "c"], selected)).toBe("indeterminate");
  expect(triState(["c", "d"], selected)).toBe(false);
});
test("a module checkbox selects and clears its APIs and shows a dash when only some are chosen; the top checkbox does the same for all", async () => {
  const { client } = fake(() => payload());
  await open(client);
  expect(box("授权模块 账号管理").getAttribute("data-state")).toBe("checked");
  expect(document.querySelector('[aria-label="API 清单"]')!.textContent).toContain("导出客户账号");
  await act(async () => box("授权 导出客户账号").click());
  expect(box("授权模块 账号管理").getAttribute("data-state")).toBe("indeterminate");
  expect(box("授权模块 账号管理").querySelector("svg")?.getAttribute("class")).toContain("lucide-minus");
  expect(box("授权模块 计费与价格").querySelector("svg")?.getAttribute("class")).toContain("lucide-check");
  expect(box("授权全部 API").getAttribute("data-state")).toBe("indeterminate");
  expect(document.body.textContent).toContain("已授权 3 / 4");
  await act(async () => box("授权模块 账号管理").click());
  expect(["授权 读取客户账号列表", "授权 导出客户账号", "授权 创建客户账号"].map(label => box(label).getAttribute("data-state"))).toEqual(["checked", "checked", "checked"]);
  await act(async () => box("授权模块 账号管理").click());
  expect(box("授权模块 账号管理").getAttribute("data-state")).toBe("unchecked");
  await act(async () => box("授权全部 API").click());
  expect(box("授权全部 API").getAttribute("data-state")).toBe("checked");
  expect(document.body.textContent).toContain("已授权 4 / 4");
  await act(async () => box("授权全部 API").click());
  expect(document.body.textContent).toContain("已授权 0 / 4");
});
test("each direction has its own list, the search narrows what the checkboxes act on, and URLs and methods are shown", async () => {
  const { client } = fake(() => payload());
  await open(client);
  const list = () => document.querySelector('[aria-label="API 清单"]')!.textContent!;
  expect(list()).toContain("/product/accounts/export");
  expect(list()).toContain("GET / POST");
  expect(list()).not.toContain("上报案卷事件");
  await act(async () => button("Client → Admin").click());
  expect(list()).toContain("上报案卷事件");
  expect(list()).not.toContain("导出客户账号");
  await act(async () => button("Admin → Client").click());
  const search = document.querySelector<HTMLInputElement>('input[aria-label="搜索 API"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "导出"); search.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(list()).toContain("导出客户账号");
  expect(list()).not.toContain("创建客户账号");
  // With only the search result visible, clearing "all" affects just that result.
  await act(async () => box("授权全部 API").click());
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, ""); search.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(box("授权 导出客户账号").getAttribute("data-state")).toBe("unchecked");
  expect(box("授权 创建客户账号").getAttribute("data-state")).toBe("checked");
});
test("saving applies the choice: save, test, wait until tested, activate, wait until converged", async () => {
  let statuses = ["testing", "testing", "tested", "activating", "converged"];
  const { client, calls } = fake(({ path }) => {
    if (path.endsWith("/authorization")) return payload({ "client-to-business": { revision: 3 } });
    if (path.includes("/authorization/")) return state("client-to-business", "Client → Admin", { configured: true, state: "pending", revision: 4 });
    if (path.endsWith("/tests")) return { status: "testing" };
    if (path.endsWith("/activations")) return { status: "activating" };
    return { status: statuses.shift() ?? "converged" };
  });
  const onApplied = await open(client);
  await act(async () => button("Client → Admin").click());
  await act(async () => box("授权 上报用户摘要与统计").click());
  expect(button("Client → Admin").textContent).toContain("已修改");
  await act(async () => button("保存并生效").click());
  // 保存、检测、激活之间按 pollMs 轮询状态，耗时随负载变化，固定等待会过早断言。
  await vi.waitFor(() => expect(document.body.textContent).toContain("授权已在节点上生效"), { timeout: 5000 });
  const writes = calls.filter(call => call.body !== undefined).map(call => call.path.replace(/^.*service-connections/, ""));
  expect(writes).toEqual(["/authorization/client-to-business", "/clients/c1/tests", "/clients/c1/activations"]);
  expect(calls.find(call => call.path.includes("/authorization/"))!.body).toEqual({ apis: ["c2b.case.events"], revision: 3 });
  expect(document.body.textContent).toContain("授权已在节点上生效");
  expect(onApplied).toHaveBeenCalledTimes(1);
  expect(document.querySelector('nav[aria-label="授权生效步骤"] li[data-complete="true"]')).not.toBeNull();
});
test("a conflicting edit reloads the latest list and applies nothing", async () => {
  let reads = 0;
  const { client, calls } = fake(({ path }) => {
    if (path.endsWith("/authorization")) { reads += 1; return payload(); }
    throw new ApiError("API 授权已被其他管理员修改，请重新读取。", 409);
  });
  await open(client);
  await act(async () => box("授权 导出客户账号").click());
  await act(async () => button("保存并生效").click());
  await tick();
  expect(document.body.textContent).toContain("授权已被其他管理员修改");
  expect(reads).toBe(2);
  expect(calls.some(call => call.path.endsWith("/tests"))).toBe(false);
});
test("a Client that is not ready keeps the saved choice pending and says why, without activating", async () => {
  const { client, calls } = fake(({ path }) => {
    if (path.endsWith("/authorization")) return payload();
    if (path.includes("/authorization/")) return state("business-to-client", "Admin → Client", { configured: true, state: "pending", revision: 1 });
    return { status: "pending_identity", readiness_error: "请先为所有已登记 Client 配置独立的数据和控制证书。" };
  });
  const onApplied = await open(client);
  await act(async () => box("授权 导出客户账号").click());
  await act(async () => button("保存并生效").click());
  await tick();
  expect(document.body.textContent).toContain("授权已保存，尚未生效：请先为所有已登记 Client 配置独立的数据和控制证书。");
  expect(calls.some(call => call.path.endsWith("/activations"))).toBe(false);
  expect(onApplied).not.toHaveBeenCalled();
});
test("unsaved changes ask before closing, and a saved-but-pending direction can be applied again", async () => {
  const { client } = fake(() => payload({ "business-to-client": { configured: true, state: "pending", revision: 2 } }));
  await open(client);
  expect(button("保存并生效").disabled).toBe(false);
  expect(document.body.textContent).toContain("授权已保存，尚未在节点上生效");
  await act(async () => box("授权 导出客户账号").click());
  await act(async () => button("取消").click());
  expect(document.body.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
  expect(button("继续编辑")).toBeDefined();
});

test("local direct saving reads back the choice without testing or activating remote nodes", async () => {
  let allowed = catalog.filter(api => api.direction === "business-to-client").map(api => api.id);
  const { client, calls } = fake(({ path, body }) => {
    if (path.endsWith("/authorization")) return { ...payload({ "business-to-client": { allowed, revision: 2 } }), local_direct_sync: true, local_direct_sync_status: "synced" };
    if (path.includes("/authorization/")) { allowed = (body as { apis: string[] }).apis; return {}; }
    throw Error("Local save must not contact nodes");
  });
  const onApplied = await open(client);
  expect(document.body.textContent).toContain("当前为本机直连授权");
  await act(async () => box("授权 导出客户账号").click());
  await act(async () => button("保存并同步到本机直连").click());
  await tick();
  expect(calls.filter(call => call.body !== undefined).map(call => call.path)).toEqual(["/service-connections/authorization/business-to-client"]);
  expect(document.body.textContent).toContain("本机直连授权快照已同步");
  expect(document.body.textContent).not.toContain("测试节点");
  expect(button("保存并同步到本机直连").disabled).toBe(true);
  expect(onApplied).toHaveBeenCalledOnce();
});

test("failed local synchronization readback never reports success", async () => {
  let reads = 0;
  const { client, calls } = fake(({ path }) => {
    if (path.endsWith("/authorization")) return { ...payload(), local_direct_sync: true, local_direct_sync_status: reads++ ? "failed" : "synced" };
    return {};
  });
  const onApplied = await open(client);
  await act(async () => box("授权 导出客户账号").click());
  await act(async () => button("保存并同步到本机直连").click());
  await tick();
  expect(document.body.textContent).toContain("保存结果尚未确认");
  expect(document.body.textContent).not.toContain("本机直连授权快照已同步");
  expect(calls.some(call => call.path.includes("/clients/"))).toBe(false);
  expect(onApplied).not.toHaveBeenCalled();
});
