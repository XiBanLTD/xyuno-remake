// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { UserContentAuditsPage } from "@/live/security-audit";
import { auditDemoRead, auditDemoRecords } from "@/live/security-audit-demo";
import { setAuditDemo } from "@/live/security-audit-data";
const state = vi.hoisted(() => ({ exportCsv: vi.fn(async () => 7) }));
vi.mock("@/live/security-audit-export", () => ({ downloadAuditCsv: state.exportCsv }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "records-ui-test", target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
let host: HTMLDivElement, root: Root;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); setAuditDemo(true); state.exportCsv.mockReset(); state.exportCsv.mockResolvedValue(7); vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) { const width = this.tagName === "TH" ? 170 : 800; return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 40, width, height: 40, toJSON: () => ({}) }; }); vi.stubGlobal("fetch", vi.fn()); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); setAuditDemo(false); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const render = (page: React.ReactNode) => act(async () => root.render(page));
const click = (text: string) => act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === text)!.click());

test("页签切换清除深链并隔离卡片范围与导出", async () => {
  route.query = { tab: "card" };
  await render(<UserContentAuditsPage />);
  const scope = () => [...host.querySelectorAll("label")].find(label => label.textContent?.startsWith("记录范围"))!.querySelector('[role="combobox"]')!;
  await chooseSelect(scope(), "card_context");
  await act(async () => host.querySelector<HTMLElement>('[role="tab"][data-state="inactive"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
  expect(route.patch).toHaveBeenCalledWith({ tab: "conversation", record_id: undefined });
  route.query = { tab: "conversation" };
  await render(<UserContentAuditsPage />);
  expect(scope().textContent).toContain("全部对话记录");
  await click("导出 CSV");
  expect((state.exportCsv.mock.calls[0] as unknown as [string,string])[1]).toContain("kind=conversation_content");
  route.query = { tab: "card" };
  await render(<UserContentAuditsPage />);
  expect(scope().textContent).toContain("卡片内容");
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
