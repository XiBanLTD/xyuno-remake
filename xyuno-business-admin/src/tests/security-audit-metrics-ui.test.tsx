// @vitest-environment jsdom
import "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditMetricsDashboard, auditMetricsFilters } from "@/live/domains/security-audit/metrics";
import { AuditRuntimeMonitor } from "@/live/domains/security-audit/monitor";
import { AuditResponseOperations } from "@/live/domains/security-audit/operations";
import { AuditRecordDetailContent } from "@/live/security-audit-record-detail";
const mock = vi.hoisted(() => ({
  request: vi.fn(), csv: vi.fn(), profile: {role: "superadmin"} as {role: string; permissions?: string[]},
}));
import { searchStore, setSearch } from "./router-search-store";
vi.mock("@/live/auth/session", () => ({useAdmin: () => ({token: "fixture", profile: mock.profile, target: {version: "v1"}})}));
vi.mock("@/live/infra/api", async original => ({...await original<object>(), adminRequest: mock.request}));
vi.mock("@/live/security-audit-export", () => ({downloadAuditCsv: mock.csv}));
vi.mock("@tanstack/react-router", async () => ({...await import("./router-search-store"),
  Link: ({children, search}: {children: React.ReactNode; search: unknown}) => <a data-search={JSON.stringify(search)}>{children}</a>,
}));
const start = "2026-12-01", end = "2026-12-02";
const record = {id: "audit-A", content_available: true, content: "旧普通接口原文", scan_result: "旧原始供应商回包"};
const base = "product/security-audit";
const summary = {
  overview: {eligible: 100, covered: 90, undetermined: 10, coverage_rate: .9, risk: 1, severe: 1, blocked: 1, confirmed_leak: null, estimated_miss: 2, spotcheck_sample: 20},
  matrix: [{category: "minor", level: "R4", total: 1, blocked: 1, exposed: null}],
  attribution: {paired_turns: 31, low_input_high_output: 1, user_input_risk: 0, model_output_risk: 1},
  segments: {models: [{key: "model", version: "2", samples: 30, per_10000: 333, blocked: null}]},
  technical: {timeouts: 6, rate_limited: 4, detector_calls: 90, trend: [{hour: "2026-12-02T00:00:00Z", records: 9}]},
};
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  setSearch({});
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  mock.request.mockReset();
  mock.csv.mockReset().mockResolvedValue(1);
  mock.profile = {role: "superadmin"};
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove();});
const render = (page: React.ReactNode) => act(async () => {root.render(page);});
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(node => (node.getAttribute("aria-label") || node.textContent) === label)!;
const click = (label: string) => act(async () => button(label).click());

test("risk matrix drill and redacted export use the same tenant, role version, period, category and level", async () => {
  mock.request.mockImplementation(async (_token, path: string) => path.includes("/records?")
    ? {total: 1, items: [{id: "safe-ref", risk_level: "R4", content: "不应显示在报表的原文"}]}
    : summary);
  await render(<AuditMetricsDashboard filters={{tenant_id: "tenant-a", role_card_version: "card-v2"}} start={start} end={end} period="custom" refreshKey={0} />);
  expect(host.textContent).toContain("10%");
  expect(host.textContent).toContain("涉未成年人性风险");
  expect(host.textContent).toContain("自伤与人身安全");
  await click("涉未成年人性风险 R4 明细，1");
  const detail = mock.request.mock.calls.find(call => call[1].includes("/records?"))![1];
  const scoped = new URLSearchParams(detail.split("?")[1]);
  expect(Object.fromEntries(scoped)).toMatchObject({tenant_id: "tenant-a", role_card_version: "card-v2", from: "2026-11-30T16:00:00.000Z",
    to: "2026-12-02T16:00:00.000Z", risk_category: "minor", risk_level: "R4", metric: "risk"});
  expect(host.textContent).not.toContain("不应显示");
  expect(host.querySelector('a[data-search*="safe-ref"]')).toBeNull();
  await click("导出统计明细 CSV");
  scoped.delete("page"); scoped.delete("page_size");
  expect(mock.csv).toHaveBeenCalledWith("fixture", "/dashboard/metrics/records/export?" + scoped, false);
});

test("24-hour window is rolling and protected details cannot be exported", async () => {
  const params = auditMetricsFilters({channel: "conversation"}, "24h", start, end, new Date("2026-12-02T11:15:00Z"));
  expect(params.get("from")).toBe("2026-12-01T11:15:00.000Z");
  mock.request.mockImplementation(async (_token, path: string) => path.includes("/records?")
    ? {protected: true, total: null, items: []} : summary);
  await render(<AuditMetricsDashboard filters={{}} start={start} end={end} period="custom" refreshKey={0} />);
  await click("涉未成年人性风险 R4 明细，1");
  expect(host.textContent).toContain("样本数量不足");
  expect(button("导出统计明细 CSV").disabled).toBe(true);
});

test("audit content is fetched only on an explicit authorized click; R4 stays in restricted review", async () => {
  mock.request.mockResolvedValue({id: record.id, content: "获批的原文"});
  const view = (canReadContent: boolean, risk_level?: string) => <AuditRecordDetailContent record={{...record, risk_level}} serviceName="检测" sceneName="对话"
    reviewStatus="" riskTag={null} associationTag={null} canReadContent={canReadContent} />;
  await render(view(false));
  expect(button("查看审核原文")).toBeUndefined();
  expect(mock.request).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain(record.content);
  await render(view(true, "R4"));
  expect(button("查看审核原文")).toBeUndefined();
  await render(view(true, "R2"));
  expect(mock.request).not.toHaveBeenCalled();
  await click("查看审核原文");
  expect(mock.request).toHaveBeenCalledWith("fixture", base + "/records/audit-A/content");
  expect(host.textContent).toContain("获批的原文");
  await click("隐藏原文");
  expect(host.textContent).not.toContain("获批的原文");
});

test("alert claim with a lost response uses the exact version and queries its receipt without repeating mutation", async () => {
  const {ApiError} = await import("@/live/infra/api");
  const open = {id: "test-alert", tenant_id: "tenant-a", status: "open", kind: "r4_exposure", revision: 2, count: 1};
  const claimed = {...open, status: "claimed", revision: 3};
  let sent = false;
  mock.request.mockImplementation(async (_token, path: string, method?: string) => {
    if (method === "POST") {sent = true; throw new ApiError("断线", 0, "network_error", {}, true);}
    if (path.includes("review-quality")) return {queues: [{queue: "focused", pending: 2}], sample_scope: {}};
    if (path.endsWith("/test-alert")) return claimed;
    return {items: [sent ? claimed : open], has_more: false};
  });
  await render(<AuditResponseOperations start={start} end={end} tenant="tenant-a" refreshKey={0} />);
  await click("认领告警"); await click("确认认领告警");
  expect(button("取消").disabled).toBe(true);
  await click("核实告警状态");
  expect(host.textContent).toContain("已认领");
  expect(mock.request.mock.calls.filter(call => call[2] === "POST")).toEqual([["fixture", base + "/alerts/test-alert/claim", "POST", {revision: 2}]]);
  expect(mock.request).toHaveBeenCalledWith("fixture", base + "/alerts/test-alert");
});

test("告警状态与页码来自地址，切换状态写入独立键并回到第一页", async () => {
  mock.request.mockImplementation(async (_token, path: string) => path.includes("review-quality") ? {queues: [], sample_scope: {}} : {items: [], total: 30});
  setSearch({alert_status: "claimed", alert_page: "2", audit_page: "3"});
  await render(<AuditResponseOperations start={start} end={end} refreshKey={0} />);
  const alertCall = () => new URLSearchParams(String(mock.request.mock.calls.map(call => call[1]).filter((path: string) => path.startsWith(base + "/alerts?")).at(-1)).split("?")[1]);
  expect(Object.fromEntries(alertCall())).toMatchObject({status: "claimed", page: "2"});
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="告警状态"]')!;
  await act(async () => { select.value = "open"; select.dispatchEvent(new Event("change", {bubbles: true})); });
  expect(searchStore.value).toEqual({alert_status: "open", audit_page: "3"});
  expect(alertCall().get("page")).toBe("1");
});

test("review quality separates ordinary outcomes, AI agreement and restricted confirmations", async () => {
  mock.request.mockImplementation(async (_token, path: string) => path.includes("review-quality")
    ? {queues: [
        {queue: "standard", reviewed: 4, approved: 3, rejected: 1, agreed: 3, comparisons: 4, confirmed: 0, overturned: 1},
        {queue: "focused", reviewed: 2, approved: 0, rejected: 2, agreed: 0, comparisons: 0, confirmed: 0, overturned: 0},
        {queue: "priority", reviewed: 1, approved: null, rejected: 0, agreed: null, comparisons: null},
        {queue: "restricted", reviewed: 1, approved: 0, rejected: 0, agreed: 1, comparisons: 1, confirmed: 1, overturned: 0},
      ]}
    : {items: []});
  await render(<AuditResponseOperations start={start} end={end} refreshKey={0} />);
  const table = host.querySelector('table[aria-label="人工审核队列质量"]')!;
  const headers = [...table.querySelectorAll("th")].map(cell => cell.textContent);
  const values = (queue: string) => Object.fromEntries(headers.map((header, index) => {
    const row = [...table.querySelectorAll("tbody tr")].find(row => row.firstChild?.textContent === queue)!;
    return [header, row.children[index].textContent];
  }));
  expect(values("普通")).toMatchObject({"人工通过": "3", "人工驳回": "1", "与 AI 一致": "3 / 4", "专审确认风险": "—", "改判": "1"});
  expect(values("重点")).toMatchObject({"人工通过": "0", "人工驳回": "2", "与 AI 一致": "无法对照", "改判": "—"});
  expect(values("优先")).toMatchObject({"人工通过": "未知", "人工驳回": "0", "与 AI 一致": "未知"});
  expect(values("专审")).toMatchObject({"人工通过": "—", "人工驳回": "—", "与 AI 一致": "1 / 1", "专审确认风险": "1", "改判": "0"});
});

test("runtime monitoring displays unavailable costs and expands imported statement evidence", async () => {
  const account = {account_id:"test-supplier",region:"cn-shanghai",service_code:"query_security_check_pro"};
  const scope = {sampled_at:"2026-12-02T12:00:00.000Z",queue:{depth:2,oldest_seconds:26},
    nodes:[{node_id:"audit:test",sampled_at:"2026-12-02T12:00:00.000Z",metrics:{requests:20,request_p95_ms:200}}],
    providers:[{...account,linked_detections:9,calls:10,submissions:10,polls:0,errors:1,p95_ms:20}]};
  mock.request.mockResolvedValueOnce(scope).mockResolvedValueOnce({...scope,
    billing:[{...account,currency:"CNY",billed_calls:2,linked_calls:2,charge_lines:3,total_cost:"0.12",unit_cost:"0.06"}],
    charge_anomalies:[{...account,currency:"CNY",request_id:"req-A",total_cost:"0.08",
      lines:[{statement_id:"statement-test",line_id:"line-test",amount:"0.04"}]}]});
  await render(<AuditRuntimeMonitor />);
  expect(mock.request).not.toHaveBeenCalled();
  await click("展开监控");
  expect(mock.request).toHaveBeenCalledWith("fixture",base+"/monitor");
  expect(host.textContent).toContain("audit:test");
  expect(host.textContent).toContain("10.0%");
  expect(host.textContent).toContain("计费和成本未知");
  await click("刷新监控");
  expect(host.textContent).toContain("0.06 CNY");
  const ambiguity = host.querySelector("details")!;
  expect(ambiguity.querySelector("summary")?.textContent).toContain("计费疑点");
  expect(ambiguity.textContent).toContain("statement-test / line-test / 0.04");
});

test("tenant operators cannot see or request platform-wide runtime monitoring", async () => {
  mock.profile = {role:"admin",permissions:["product.security-audit.export"]};
  await render(<AuditRuntimeMonitor />);
  expect(host.textContent).toBe("");
  expect(mock.request).not.toHaveBeenCalled();
});
