// @vitest-environment jsdom
import "./ui-controls";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditDashboardPage } from "@/live/security-audit";
import { WorkloadPage } from "@/live/domains/workload/page";

const timeoutMessage = "查询范围过大，请缩小时间范围或增加筛选条件后重试。";
const state = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  patch: (_patch: Record<string, string | undefined>) => {},
  error: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: state.error, warning: vi.fn(), success: vi.fn(), dismiss: state.dismiss } }));
vi.mock("@/live/auth/session", () => ({
  useAdmin: () => ({ token: "test", target: { version: "v1" }, profile: { role: "admin", permissions: [] } }),
}));
vi.mock("@/live/infra/query", () => ({
  useQuery: () => {
    const [query, setQuery] = useState(state.query);
    const patch = (next: Record<string, string | undefined>) => setQuery(previous => ({ ...previous, ...next }) as Record<string, string>);
    state.patch = patch;
    return [query, patch];
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => undefined,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/live/domains/accounts/admin-accounts-api", () => ({ accountsRequest: vi.fn(async () => ({ id: "a", name: "张晓雯" })) }));
vi.mock("recharts", () => ({ ResponsiveContainer: () => null, AreaChart: () => null, Area: () => null, CartesianGrid: () => null, XAxis: () => null, Tooltip: () => null }));

// Same body shape as the backend's business-admin error response (503 query_timeout).
const timeout = () => Response.json({ code: "query_timeout", data: null, message: timeoutMessage }, { status: 503 });
const summary = { total: 20, risk_count: 2, risk_categories: [], dimensions: [], trend: [], top_labels: [], stages: [] };
const days = ["2026-11-19", "2026-11-20", "2026-11-21"];
const person = { admin_id: "a", handled: 3, decided: 3, active_seconds: 1200, holding: 0, exception: 0, check_issues: 0, transferred_in: 0, transferred_out: 0,
  oldest_holding_since: null, duration_median_seconds: 600, duration_p90_seconds: 1200, conclusions: { approved: 3, rejected: 0, upheld: 0, dismissed: 0 },
  daily: days.map(day => ({ day, handled: 1, decided: 1, active_seconds: 400, holding_end: 0 })) };
const workload = {
  range: { from: days[0], to: days[2], time_zone: "Asia/Shanghai" },
  totals: { handled: 3, decided: 3, holding: 0, exception: 0, active_seconds: 1200, duration_median_seconds: 600, oldest_holding_since: null },
  days: days.map(day => ({ day, handled: 1, active_seconds: 400 })),
  people: [person],
};

let host: HTMLDivElement, root: Root;
let timingOut: boolean;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.error.mockClear(); state.dismiss.mockClear(); timingOut = false;
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const mount = async (node: React.ReactNode) => { await act(async () => root.render(node)); await settle(); };
const notices = () => state.error.mock.calls.filter(([message]) => message === timeoutMessage);
const refresh = async () => {
  const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="刷新"]');
  await act(async () => buttons[buttons.length - 1].click());
  await settle();
};

function auditFetch() {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.includes("/dashboard/records")) return Response.json(summary);
    return timingOut ? timeout() : Response.json({ total: 1, items: [{ id: "record-1", tenant_id: "tenant-loaded", model_id: "model-loaded", audit_source: "realtime" }] });
  }));
}

test("安全审计明细：刷新时查询超时，显示服务端提示并保留已加载明细", async () => {
  auditFetch(); state.query = { metric: "total" };
  await mount(<AuditDashboardPage />);
  expect(host.textContent).toContain("tenant-loaded");
  expect(state.error).not.toHaveBeenCalled();

  timingOut = true;
  await refresh();

  expect(notices()).toHaveLength(1);
  expect(notices()[0][1]).toMatchObject({ description: "已保留上次成功读取的内容，可能不是最新结果。", action: { label: "重试" } });
  expect(host.textContent).toContain("tenant-loaded");
  expect(host.textContent).toContain("model-loaded");
});

test("安全审计明细：更换时间范围后查询超时，显示服务端提示", async () => {
  auditFetch(); state.query = { metric: "total" };
  await mount(<AuditDashboardPage />);

  timingOut = true;
  await act(async () => state.patch({ audit_period: "7d" }));
  await settle();

  expect(notices()).toHaveLength(1);
  expect(notices()[0][1]).toMatchObject({ action: { label: "重试" } });
});

test("安全审计明细：查询超时后重试成功，恢复数据", async () => {
  auditFetch(); state.query = { metric: "total" };
  await mount(<AuditDashboardPage />);
  timingOut = true;
  await refresh();
  expect(notices()).toHaveLength(1);

  timingOut = false;
  await act(async () => { notices()[0][1].action.onClick(); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(host.textContent).toContain("tenant-loaded");
  expect(state.dismiss).toHaveBeenCalled();
});

test("工作量页：刷新时查询超时，显示服务端提示并保留已加载人员", async () => {
  state.query = { from: days[0], to: days[2] };
  vi.stubGlobal("fetch", vi.fn(async () => timingOut ? timeout() : Response.json(workload)));
  await mount(<WorkloadPage />);
  expect(host.querySelector("tbody")).not.toBeNull();
  expect(host.querySelector('[aria-label="工作量汇总"]')?.textContent).toContain("3");
  expect(state.error).not.toHaveBeenCalledWith(timeoutMessage, expect.anything());

  timingOut = true;
  await refresh();

  expect(notices()).toHaveLength(1);
  expect(notices()[0][1]).toMatchObject({ action: { label: "重试" } });
  expect(host.querySelector("tbody")).not.toBeNull();
  expect(host.querySelector('[aria-label="工作量汇总"]')?.textContent).toContain("3");
});

test("工作量页：更换时间范围后查询超时，显示服务端提示", async () => {
  state.query = { from: days[0], to: days[2] };
  vi.stubGlobal("fetch", vi.fn(async () => timingOut ? timeout() : Response.json(workload)));
  await mount(<WorkloadPage />);

  timingOut = true;
  await act(async () => state.patch({ from: "2026-11-01", to: "2026-11-21" }));
  await settle();

  expect(notices()).toHaveLength(1);
});
