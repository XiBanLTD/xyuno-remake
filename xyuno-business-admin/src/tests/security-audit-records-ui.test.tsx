// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { CardAuditsPage, ConversationAuditsPage, AuditSettingsPage } from "@/live/security-audit";
vi.mock("@/live/infra/resource", () => ({ useResourceRead: (path: string) => ({data: auditDemoRead(path.replace('product/security-audit', '')), loading: false, refresh: vi.fn()}) }));
import { auditDemoRead } from './fixtures/security-audit-demo';
const notifications = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: notifications }));
const state = vi.hoisted(() => ({ exportCsv: vi.fn(async () => 7) }));
vi.mock("@/live/security-audit-export", () => ({ downloadAuditCsv: state.exportCsv }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "records-ui-test", target: { version: "v1" }, profile: { role: "admin", permissions: ["product.security-audit.export"] } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.clearAllMocks(); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); state.exportCsv.mockReset(); state.exportCsv.mockResolvedValue(7); vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) { const width = this.tagName === "TH" ? 170 : 800; return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 40, width, height: 40, toJSON: () => ({}) }; }); vi.stubGlobal("fetch", vi.fn()); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const render = (page: React.ReactNode) => act(async () => root.render(page));
const click = (text: string) => act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === text)!.click());

test("记录页使用共享列设置/可键盘调列宽/连续页序号，移除模式切换整栏", async () => {
  await render(<ConversationAuditsPage />);
  expect(host.querySelectorAll('[aria-label="编辑列"]')).toHaveLength(1);
  const resizer = host.querySelector('[role="separator"][aria-label="检测时间列宽"]')!;
  const before = Number(resizer.getAttribute("aria-valuenow"));
  await act(async () => resizer.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(Number(host.querySelector('[role="separator"][aria-label="检测时间列宽"]')!.getAttribute("aria-valuenow"))).toBe(before + 8);
  expect(host.querySelector("thead")?.textContent).toContain("序号");
  expect(host.querySelector('[data-slot="table-container"]')?.className).not.toContain("max-h");
  expect(host.textContent).not.toContain("演示数据");
  expect(host.textContent).not.toContain("切回真实数据"); expect(host.textContent).not.toContain("查看演示数据");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑列"]')!.click());
  expect(document.querySelector('[data-radix-popper-content-wrapper]')?.textContent).toContain("检测时间");
  expect(fetch).not.toHaveBeenCalled();
});
test("导出按当前完整筛选参数请求，移除分页并保留演示来源", async () => {
  await render(<ConversationAuditsPage />);
  const risk = [...host.querySelectorAll("label")].find(label => label.textContent?.startsWith("风险等级"))!.querySelector('[role="combobox"]')!;
  await chooseSelect(risk, "high");
  await click("导出 CSV");
  const [token, path, demo] = state.exportCsv.mock.calls[0] as unknown as [string, string, boolean];
  const url = new URL(path, "http://localhost");
  expect(token).toBe("records-ui-test"); expect(demo).toBe(false);
  expect(url.pathname).toBe("/records/export"); expect(url.searchParams.get("kind")).toBe("conversation_content"); expect(url.searchParams.get("risk_level")).toBe("high");
  expect(url.searchParams.has("page")).toBe(false); expect(url.searchParams.has("page_size")).toBe(false);
  expect(notifications.success).toHaveBeenCalledWith("已导出 7 条记录"); expect(fetch).not.toHaveBeenCalled();
});
test("导出超过范围等错误保留筛选与列表，不显示成功回执", async () => {
  state.exportCsv.mockRejectedValue(new Error("导出超过 5000 条，请缩小筛选范围。"));
  await render(<ConversationAuditsPage />); await click("导出 CSV");
  expect(notifications.error).toHaveBeenCalledWith("导出超过 5000 条，请缩小筛选范围。"); expect(host.textContent).not.toContain("请缩小筛选范围"); expect(host.textContent).not.toContain("已导出 7"); expect(host.querySelector("tbody tr")).not.toBeNull();
});
test("设置只展示当前真实同步状态，不合成演示任务", async () => {
 await render(<AuditSettingsPage />);
 expect(host.querySelector('[aria-label="同步任务"] tbody')?.querySelectorAll("tr")).toHaveLength(1);
 expect(host.textContent).not.toContain("演示数据");
});

vi.mock("@/live/infra/query", () => ({ useQuery: () => [{}, () => {}] }));
