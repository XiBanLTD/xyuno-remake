import { auditDemoRead as auditFixtureRead } from "./fixtures/security-audit-demo";
vi.mock("@/live/infra/resource", () => ({ useResourceRead: (path: string) => ({data: path.startsWith("product/security-audit/risk-reviews?") ? {items: [], total: 0} : auditFixtureRead(path.replace("product/security-audit", "")), loading: false, refresh: vi.fn()}) }));
// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { UserContentAuditsPage } from "@/live/security-audit";
import { auditDemoRead, auditDemoRecords } from "@/tests/fixtures/security-audit-demo";
const state = vi.hoisted(() => ({ exportCsv: vi.fn(async () => 7), profile: {} as Record<string, unknown> }));
vi.mock("@/live/security-audit-export", () => ({ downloadAuditCsv: state.exportCsv }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "records-ui-test", profile: state.profile, target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
let host: HTMLDivElement, root: Root;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); state.profile = {}; state.exportCsv.mockReset(); state.exportCsv.mockResolvedValue(7); vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) { const width = this.tagName === "TH" ? 170 : 800; return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 40, width, height: 40, toJSON: () => ({}) }; }); vi.stubGlobal("fetch", vi.fn()); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const render = (page: React.ReactNode) => act(async () => root.render(page));
const click = (text: string) => act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === text)!.click());

test("页签固定独立范围，切换清除深链并隔离筛选与导出", async () => {
  state.profile = { role: "admin", permissions: ["product.security-audit.export"] };
  route.query = { tab: "card" };
  await render(<UserContentAuditsPage />);
  expect(host.textContent).not.toContain("记录范围");
  const filter = (name: string) => [...host.querySelectorAll("label")].find(label => label.textContent?.startsWith(name))!.querySelector('[role="combobox"]')!;
  expect(host.textContent).toContain("发布审核");
  expect([...host.querySelectorAll("label")].some(label=>label.textContent?.startsWith("风险等级"))).toBe(false);

  await act(async () => host.querySelector<HTMLElement>('[role="tab"][data-state="inactive"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
  expect(route.patch).toHaveBeenCalledWith(expect.objectContaining({ tab: "conversation", record_id: undefined }));
  route.query = { tab: "conversation" };
  await render(<UserContentAuditsPage />);
  expect(filter("风险等级").textContent).toBe("全部");
  await chooseSelect(filter("关联状态"), "false");
  await chooseSelect(filter("风险等级"), "medium");
  await click("导出 CSV");
  const path = (state.exportCsv.mock.calls[0] as unknown as [string,string])[1];
  expect(path).toContain("kind=conversation_content");
  expect(path).toContain("linked=false");
  expect(path).toContain("risk_level=medium");
  expect(path).not.toContain("page=");
  route.query = { tab: "card" };
  await render(<UserContentAuditsPage />);
  expect([...host.querySelectorAll("label")].some(label=>label.textContent?.startsWith("风险等级"))).toBe(false);
  expect(filter("关联状态").textContent).toBe("全部");
  expect(host.textContent).not.toContain("记录范围");
  expect(fetch).not.toHaveBeenCalled();
});
const route = vi.hoisted(() => ({ query: {} as Record<string,string>, patch: vi.fn() }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => [route.query, route.patch] }));

test("对话集合分页总数和导出保留未关联及未知环节，排除卡片内容", () => {
  const expected = auditDemoRecords.filter(row => row.object_type === "conversation");
  const first = auditDemoRead("/records?kind=conversation_content&page=1&page_size=1");
  expect(first.total).toBe(expected.length);
  expect(first.items).toHaveLength(1);
  expect(expected.some(row => !row.account_id)).toBe(true);
  expect(expected.some(row => row.service_code === "other_security_check")).toBe(true);
  const exported = auditDemoRead("/records/export?kind=conversation_content");
  expect(exported.record_count).toBe(expected.length);
  expect(String(exported.csv)).not.toContain('"card_security_check"');
  expect(auditDemoRead("/records?kind=all").total).toBe(auditDemoRecords.length);
});

test("只有已获授权的租户专岗可以打开风险复核页签", async () => {
  route.query = { tab: "risk" };
  state.profile = { role: "dealer", tenant_id: "tenant", permissions: [] };
  await render(<UserContentAuditsPage />);
  expect(host.textContent).not.toContain("风险复核工单");
  expect(host.textContent).not.toContain("导出 CSV");
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("卡片审计");

  state.profile = { ...state.profile, permissions: ["product.security-risk.review"] };
  await render(<UserContentAuditsPage />);
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("风险复核工单");
});
