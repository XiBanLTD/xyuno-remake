// @vitest-environment jsdom
import { act } from "react";
import { chooseSelect } from "../ui-controls";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const state = vi.hoisted(() => ({ version: "v0", path: "/accounts", profile: { role: "superadmin" } as Record<string, string>, request: vi.fn(), navigate: vi.fn() }));
vi.mock("@/live/target", () => ({ useAdminTarget: () => ({ id: "old-local", version: state.version }) }));
vi.mock("@/live/session", () => ({ useAdmin: () => ({ token: "old-token", profile: state.profile }) }));
vi.mock("@tanstack/react-router", () => ({ useRouterState: ({ select }: { select: (value: unknown) => unknown }) => select({ location: { pathname: state.path } }), useNavigate: () => state.navigate }));
vi.mock("@/live/api", async importOriginal => ({ ...await importOriginal<typeof import("@/live/api")>(), adminRequest: state.request }));
vi.mock("@/live/ticket-conversation", () => ({ TicketConversation: ({ ticket }: { ticket: { id: string } }) => <p>共享客服会话 {ticket.id}</p> }));
vi.mock("@/live/pages", () => ({ useQuery: () => [{}, vi.fn()] }));
vi.mock("@/live/workflows/orders", () => ({ WorkOrdersPage: ({ fixedSource }: { fixedSource: string }) => <p>共享工单 {fixedSource}</p> }));
vi.mock("@/live/workflows/editor", () => ({ WorkflowPage: () => <p>共享流程</p> }));
vi.mock("@/live/components", () => ({ title: (row: Record<string, unknown>) => row.name || row.id, DataView: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre> }));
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
import { LegacyReadonlyApp } from "@/live/v0/legacy-readonly";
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
test("v0 creator and work-order routes reuse the scoped workflow UI while restricted identities remain blocked", async () => {
  for (const path of ["/work-orders", "/creators"]) { state.path = path; await mount(); expect(host.textContent).toContain(path === "/creators" ? "共享工单 creator" : "共享工单 "); expect(host.textContent).not.toContain("v1 原页面"); }
  state.path = "/workflows"; await mount(); expect(host.textContent).toContain("共享流程");
  state.path = "/work-orders"; state.profile = { role: "admin", access: "review_tickets" }; await mount(); expect(host.textContent).toContain("无法访问");
  state.path = "/accounts"; state.profile = { role: "admin", access: "review_tickets" }; await mount(); expect(state.request).not.toHaveBeenCalled();
});
test("old account list preserves cursor navigation and reads detail/history using only old paths", async () => {
  state.request.mockImplementation(async (_token: string, path: string) => path.includes("/old_1") ? { id: "old_1", display: { name: "旧昵称" }, next_day: "2026-01-01", days: [{ day: "2026-01-02", active_ms: 60000 }] } : { items: [{ id: "old_1", display: { name: "旧昵称" }, product_status: "active", online_ms: 120000 }], next_cursor: "opaque/+=" });
  await mount(); expect(host.textContent).toContain("旧昵称"); expect(host.textContent).not.toContain("v1 原页面");
  await act(async () => button("下一页").click()); expect(state.request.mock.calls.at(-1)?.[1]).toContain("cursor=opaque%2F%2B%3D");
  await act(async () => button("上一页").click()); expect(state.request.mock.calls.at(-1)?.[1]).not.toContain("cursor=");
  await act(async () => button("查看").click()); expect(state.request.mock.calls.at(-1)?.[1]).toBe("product/accounts/old_1?limit=10");
  await act(async () => button("查看更早的每日活跃记录").click()); expect(state.request.mock.calls.at(-1)?.[1]).toContain("before=2026-01-01");
  await act(async () => button("关闭详情").click()); expect(host.querySelector("aside")).toBeNull();
  expect(state.request.mock.calls.every(call => call.length === 2 && String(call[1]).startsWith("product/accounts"))).toBe(true);
});
test("old support queue opens the shared conversation with authorized detail read", async () => {
  state.path = "/tickets"; state.profile = { role: "admin", access: "review_tickets" };
  state.request.mockResolvedValue({ items: [{ id: "ticket_1", subject: "客服问题" }], next_cursor: null }); await mount();
  expect(host.textContent).toContain("标记已读"); expect([...host.querySelectorAll("button")].some(item => item.textContent === "查看")).toBe(false);
  expect(state.request.mock.calls).toEqual([["old-token", "product/tickets?limit=10"]]);
  state.request.mockResolvedValue({ id: "ticket_1", messages: [] });
  await act(async () => button("查看对话").click());
  expect(state.request.mock.calls.at(-1)?.[1]).toBe("product/tickets/ticket_1?limit=10");
  expect(host.textContent).toContain("共享客服会话 ticket_1");
});

test("v0 page-size changes send limit, clear cursor history and start from the first page", async () => {
  state.request.mockResolvedValue({items:[{id:"old_1"}],next_cursor:"next-old"});
  await mount();
  await act(async () => button("下一页").click());
  expect(state.request.mock.calls.at(-1)?.[1]).toContain("cursor=next-old");
  await chooseSelect(host.querySelector('[role="combobox"]')!, "20");
  expect(state.request.mock.calls.at(-1)?.[1]).toBe("product/accounts?limit=20");
  expect(host.textContent).toContain("第 1 页");
  expect(button("上一页").disabled).toBe(true);
});
