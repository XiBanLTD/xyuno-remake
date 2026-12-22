// @vitest-environment jsdom
import "./ui-controls";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditDashboardPage } from "@/live/security-audit";
const state = vi.hoisted(() => ({ detail: {} as Record<string, unknown>, paths: [] as string[], query: {} as Record<string, string> }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "test", target: { version: "v1" }, profile: { role: "admin", permissions: [] } }) }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => { const [query, setQuery] = useState(state.query); return [query, (patch: Record<string, string>) => setQuery({ ...query, ...patch })]; } }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@/live/security-audit-export", () => ({ downloadAuditCsv: vi.fn() }));
vi.mock("@/live/security-audit-data", () => ({ useAuditDemo: () => false, useAuditData: () => ({ data: { total: 20, risk_count: 2, risk_categories: [], dimensions: [], trend: [], top_labels: [], stages: [] }, loading: false, refresh: vi.fn() }) }));
vi.mock("@/live/infra/resource", () => ({ useResourceRead: (path: string) => { if (path) state.paths.push(path); return { data: path.includes("/dashboard/records?") ? state.detail : undefined, loading: false, error: "", refresh: vi.fn() }; } }));
vi.mock("recharts", () => ({ ResponsiveContainer: () => null, AreaChart: () => null, Area: () => null, CartesianGrid: () => null, XAxis: () => null, Tooltip: () => null }));
let host: HTMLDivElement, root: Root;
const items = [{ id: "record-1", risk_level: "R1", review_state: "pending", audit_source: "realtime" }];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.paths = []; state.query = { metric: "total" };
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = async (detail: Record<string, unknown>) => { state.detail = detail; await act(async () => root.render(<AuditDashboardPage />)); };
const button = (text: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent === text)!;
const pager = () => host.querySelector('nav[aria-label="分页"]')!;

test("total_capped 时总数显示为 total 的千分位加“+”，不推算总页数", async () => {
  await render({ total: 10000, total_capped: true, has_next: true, unprojected_count: 7, items });
  expect(pager().textContent).toContain("共 10,000+ 条");
  expect(pager().textContent).not.toContain("/ 1000");
  expect(host.querySelector<HTMLInputElement>('input[aria-label="选择页码"]')!.max).toBe("");
});
test("上限数值取自响应而不是写死", async () => {
  await render({ total: 5000, total_capped: true, has_next: true, items });
  expect(pager().textContent).toContain("共 5,000+ 条");
});
test("has_next 为 true 时下一页可用并翻页，为 false 时禁用", async () => {
  await render({ total: 10000, total_capped: true, has_next: true, items });
  expect(button("下一页").disabled).toBe(false);
  await act(async () => button("下一页").click());
  expect(new URLSearchParams(state.paths.filter(p => p.includes("/dashboard/records?")).at(-1)!.split("?")[1]).get("page")).toBe("2");
  await render({ total: 10000, total_capped: true, has_next: false, items });
  expect(button("下一页").disabled).toBe(true);
});
test("capped 时 has_next 优先于 page*size<total，可翻过 total/size", async () => {
  state.query = { metric: "total", audit_page: "1000" };
  await render({ total: 10000, total_capped: true, has_next: true, items });
  expect(button("下一页").disabled).toBe(false);
});
test("未返回新字段时保持原行为：精确总数、按 page*size<total 判断下一页", async () => {
  await render({ total: 30, items });
  expect(pager().textContent).toContain("共 30 条");
  expect(pager().textContent).not.toContain("+");
  expect(pager().textContent).toContain("/ 3");
  expect(button("下一页").disabled).toBe(false);
  state.query = { metric: "total", audit_page: "3" };
  root.unmount(); root = createRoot(host);
  await render({ total: 30, items });
  expect(button("下一页").disabled).toBe(true);
});
