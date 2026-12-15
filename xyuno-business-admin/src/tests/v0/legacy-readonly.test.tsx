// @vitest-environment jsdom
import { act } from "react";
import { chooseSelect } from "../ui-controls";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const state = vi.hoisted(() => ({ version: "v0", path: "/accounts", profile: { role: "superadmin" } as Record<string, string>, request: vi.fn(), navigate: vi.fn() }));
vi.mock("@/live/infra/target", () => ({ useAdminTarget: () => ({ id: "old-local", version: state.version }), getActiveTarget: () => ({ id: "old-local" }), getTargetEpoch: () => 0 }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "old-token", profile: state.profile }) }));
vi.mock("@tanstack/react-router", () => ({ useRouterState: ({ select }: { select: (value: unknown) => unknown }) => select({ matches: [{ pathname: state.path }] }), useRouter: () => undefined, useNavigate: () => state.navigate }));
vi.mock("@/live/infra/api", async importOriginal => ({ ...await importOriginal<typeof import("@/live/infra/api")>(), adminRequest: state.request }));
vi.mock("@/live/domains/support/ticket-conversation", () => ({ TicketConversation: ({ ticket }: { ticket: { id: string } }) => <p>共享客服会话 {ticket.id}</p> }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => [{}, vi.fn()] }));
vi.mock("@/live/domains/workflows/orders", () => ({ WorkOrdersPage: ({ fixedSource }: { fixedSource: string }) => <p>共享工单 {fixedSource}</p> }));
vi.mock("@/live/domains/workflows/editor", () => ({ WorkflowPage: () => <p>共享流程</p> }));
vi.mock("@/live/shared/display", async original => ({ ...await original<typeof import("@/live/shared/display")>(), title: (row: Record<string, unknown>) => row.name || row.id }));
vi.mock("@/live/compat/v0/legacy-dashboard", () => ({ LegacyDashboard: ({data}: {data: unknown}) => <pre>{JSON.stringify(data)}</pre> }));
vi.mock("@/live/shared/data-view", () => ({ DataView: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre> }));
vi.mock("@/lib/table-columns", () => ({ useTableColumns: (_app: string, _id: string, columns: unknown[]) => ({ visibleColumns: columns, sizing: {}, editor: null }) }));
vi.mock("@/components/shared/right-drawer", () => ({ RightDrawer: ({ children, onClose }: { children: React.ReactNode; onClose: () => void }) => <aside>{children}<button onClick={onClose}>关闭详情</button></aside> }));
vi.mock("@xinyuzhou/admin-ui", async importOriginal => ({
  ...await importOriginal<typeof import("@xinyuzhou/admin-ui")>(),
  DataTable: ({ rows, columns }: { rows: unknown[]; columns: { id: string; cell: (row: unknown) => React.ReactNode }[] }) => <table><tbody>{rows.map((row, index) => <tr key={index}>{columns.map(column => <td key={column.id}>{column.cell(row)}</td>)}</tr>)}</tbody></table>,
  DeferredLoading: ({ children }: { children: React.ReactNode }) => children,
  FilterField: ({ label, children }: { label: string; children: React.ReactNode }) => <label>{label}{children}</label>,
  ListPage: ({ title, children, filters, pagination }: { title: string; children: React.ReactNode; filters: React.ReactNode; pagination: React.ReactNode }) => <section><h1>{title}</h1>{filters}{children}{pagination}</section>,
  SelectControl: ({ children, value, onValueChange, ...rest }: { children: React.ReactNode; value: string; onValueChange: (value: string) => void }) => <select {...rest} value={value} onChange={event => onValueChange(event.target.value)}>{children}</select>,
}));
import { LegacyReadonlyApp } from "@/live/compat/v0/legacy-readonly";
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.version = "v0"; state.path = "/accounts"; state.profile = { role: "superadmin" }; state.request.mockReset(); state.navigate.mockReset();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const mount = () => act(async () => root.render(<LegacyReadonlyApp><p>v1 原页面</p></LegacyReadonlyApp>));
const button = (label: string) => [...host.querySelectorAll("button")].find(item => item.textContent === label)!;
test("v1 mounts the original page and never reads the old product", async () => {
  state.version = "v1"; await mount();
  expect(host.textContent).toBe("v1 原页面"); expect(state.request).not.toHaveBeenCalled();
});
test.each(["content-audits", "audit-dashboard", "card-audits", "conversation-audits", "user-safety", "audit-settings"])("v0 blocks the v1 security audit route %s without requesting data", async module => {
  state.path = "/" + module;
  await mount();
  expect(host.textContent).toContain("无法访问");
  expect(host.textContent).not.toContain("v1 原页面");
  expect(state.request).not.toHaveBeenCalled();
});
test("v0 creator and work-order routes reuse the scoped workflow UI while restricted identities remain blocked", async () => {
  for (const path of ["/work-orders", "/creators"]) { state.path = path; await mount(); expect(host.textContent).toContain(path === "/creators" ? "共享工单 creator" : "共享工单 "); expect(host.textContent).not.toContain("v1 原页面"); }
  state.path = "/workflows"; await mount(); expect(host.textContent).toContain("共享流程");
  state.path = "/work-orders"; state.profile = { role: "admin", access: "review_tickets" }; await mount(); expect(host.textContent).toContain("共享工单 publication");
  state.path = "/accounts"; state.profile = { role: "admin", access: "review_tickets" }; await mount(); expect(state.request).not.toHaveBeenCalled();
});
test("legacy invitation list preserves cursor navigation and displays row detail", async () => {
  state.path = "/registration-invites";
  state.request.mockResolvedValue({ items: [{ id: "old_1", code: "OLD_CODE", status: "active" }], next_cursor: "opaque/+=" });
  await mount(); expect(host.textContent).toContain("OLD_CODE"); expect(host.textContent).not.toContain("v1 原页面");
  await act(async () => button("下一页").click()); expect(state.request.mock.calls.at(-1)?.[1]).toContain("cursor=opaque%2F%2B%3D");
  await act(async () => button("上一页").click()); expect(state.request.mock.calls.at(-1)?.[1]).not.toContain("cursor=");
  await act(async () => button("查看").click()); expect(host.querySelector("aside")?.textContent).toContain("OLD_CODE");
  await act(async () => button("关闭详情").click()); expect(host.querySelector("aside")).toBeNull();
  expect(state.request.mock.calls.every(call => call.length === 2 && String(call[1]).startsWith("product/registration-invites"))).toBe(true);
});
test("compatible v0 operation routes mount the original complete page rather than the simplified legacy list", async () => {
  for (const module of ["accounts", "tickets", "reviews", "publications", "catalog", "activities", "participations", "earnings", "withdrawals"]) {
    state.path = "/" + module; await mount();
    expect(host.textContent).toBe("v1 原页面");
  }
  expect(state.request).not.toHaveBeenCalled();
  state.profile = { role: "admin", access: "review_tickets" };
  state.path = "/tickets"; await mount(); expect(host.textContent).toBe("v1 原页面");
  state.path = "/catalog"; await mount(); expect(host.textContent).toContain("无法访问");
});

test("v0 page-size changes send limit, clear cursor history and start from the first page", async () => {
  state.path = "/registration-invites";
  state.request.mockResolvedValue({items:[{id:"old_1"}],next_cursor:"next-old"});
  await mount();
  await act(async () => button("下一页").click());
  expect(state.request.mock.calls.at(-1)?.[1]).toContain("cursor=next-old");
  await chooseSelect(host.querySelector('[role="combobox"]')!, "20");
  expect(state.request.mock.calls.at(-1)?.[1]).toBe("product/registration-invites?limit=20");
  expect(host.textContent).toContain("第 1 页");
  expect(button("上一页").disabled).toBe(true);
});

test("v0 push logical pages 1/2 and 3/4 read the correct fixed source page", async () => {
  state.path = "/dashboard";
  state.request.mockImplementation(async (_token: string, path: string) => {
    const page = Number(new URL(path, "http://localhost").searchParams.get("push_page") || 1);
    return { works: Array.from({ length: 20 }, (_, i) => ({ id: `work-${(page - 1) * 20 + i + 1}` })), push_page: page, push_page_size: 20, push_total: 40, push_has_more: page === 1 };
  });
  await mount();
  await act(async () => {
    const view = host.querySelector<HTMLSelectElement>('#legacy-view')!;
    view.value = 'push'; view.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  for (let page = 1; page <= 4; page++) {
    const result = JSON.parse(host.querySelector('pre')!.textContent!);
    expect(result.works.map((work: Record<string, string>) => work.id)).toEqual(Array.from({ length: 10 }, (_, i) => `work-${(page - 1) * 10 + i + 1}`));
    expect(state.request.mock.calls.at(-1)?.[1]).toContain('push_page=' + Math.ceil(page / 2));
    expect(button('下一页').disabled).toBe(page === 4);
    if (page < 4) await act(async () => button('下一页').click());
  }
});


test("old prices items expose editable persisted revision rather than a revision-zero rewrite", async () => {
  state.path = "/system-models";
  state.request.mockImplementation(async (_token: string, _path: string, method?: string) => method ? { model: "old-model", revision: 8 } : { items: [{ model: "old-model", mode: "per_success", enabled: true, unit_price: 1250000, max_charge: 100000000, revision: 7 }] });
  await mount();
  await act(async () => button("old-model · 编辑").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("单次价格");
  await act(async () => dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(state.request.mock.calls.some(call => call[1] === "product/prices" && call[2] === "POST" && call[3].revision === 7 && call[3].unit_price === 1250000)).toBe(true);
});

test("old invitation generation only submits count and retains generated codes", async () => {
  state.path = "/registration-invites";
  state.request.mockImplementation(async (_token: string, _path: string, method?: string) => method ? { items: [{ id: 4, code: "GENERATED-CODE", revision: 1, state: "active" }] } : { items: [], next_cursor: "" });
  await mount();
  await act(async () => button("生成邀请码").click());
  await act(async () => document.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(state.request.mock.calls.some(call => call[2] === "POST" && JSON.stringify(call[3]) === '{"count":10}')).toBe(true);
  expect(host.textContent).toContain("GENERATED-CODE");
  expect(button("复制生成结果")).toBeTruthy();
});

test.each(["/messages", "/sign-out"])("v0 preserves the shared route %s", async path => {
  state.path = path;
  await mount();
  expect(host.textContent).toBe("v1 原页面");
  expect(state.request).not.toHaveBeenCalled();
});

test("v0 index redirects to the accessible legacy home", async () => {
  state.path = "/";
  state.profile = { role: "admin", access: "review_tickets" };
  await mount();
  expect(host.textContent).not.toContain("v1 原页面");
  expect(state.navigate).toHaveBeenCalledWith({ to: "/$module", params: { module: "reviews" }, search: {}, replace: true });
});
