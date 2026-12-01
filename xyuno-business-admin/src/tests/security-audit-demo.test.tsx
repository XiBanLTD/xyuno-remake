// @vitest-environment jsdom
import "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { auditDemoRead, auditDemoRecords } from "@/live/security-audit-demo";
import { setAuditDemo } from "@/live/security-audit-data";
import { UserSafetyPage, CardAuditsPage, AuditSettingsPage } from "@/live/security-audit";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "demo-audit-test", target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@/live/domains/analytics/dashboard-trend", () => ({ DashboardTrend: () => <div data-testid="demo-trend" /> }));
let root: Root, host: HTMLDivElement;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); setAuditDemo(true); vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [], total: 0, visibility: { unlinked: true }, summary: { record_count: 4, linked_count: 0, unlinked_count: 4, participant_count: 0 } }))); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); setAuditDemo(false); vi.unstubAllGlobals(); });
const render = (page: React.ReactNode) => act(async () => root.render(page));
test("同一fixture驱动总览、用户、场景和真正独立的模拟卡片，不写真实数据", () => {
  const dashboard = auditDemoRead("/dashboard?dimension=all&scenario=all"), users = auditDemoRead("/users?page=1&page_size=20"), cards = auditDemoRead("/records?kind=card&page_size=100");
  expect(dashboard.total).toBe(auditDemoRecords.length);
  expect((users.summary as Record<string, number>).record_count).toBe(dashboard.total);
  expect(users.total).toBe(10); expect(cards.total).toBe(10);
  expect((cards.items as Record<string, unknown>[]).every(item => item.object_type === "card" && item.conversation_id === null)).toBe(true);
  expect((dashboard.trend as Record<string, number>[]).reduce((sum, day) => sum + day.total, 0)).toBe(dashboard.total);
  const cardDashboard = auditDemoRead("/dashboard?scenario=card&dimension=all"); expect(cardDashboard.total).toBe(cards.total);
  expect((cardDashboard.association as Record<string, number>).conversation_count).toBe(0);
  expect((cardDashboard.association as Record<string, number>).card_context_count).toBe(0);
  expect((cardDashboard.association as Record<string, number>).card_content_count).toBe(10);
  const items = users.items as Record<string, unknown>[];
  expect(items.reduce((sum, user) => sum + Number(user.record_count), 0)).toBe((users.summary as Record<string, number>).linked_count);
  const user = items[0], detail = auditDemoRead(`/users/${encodeURIComponent(String(user.account_id))}?tenant_id=${encodeURIComponent(String(user.tenant_id))}`);
  expect((detail.user as Record<string, unknown>).record_count).toBe(user.record_count);
  expect((detail.recent_records as unknown[]).length).toBeGreaterThan(0);
  expect((detail.by_risk as Record<string, number>[]).reduce((sum, item) => sum + item.count, 0)).toBe(user.record_count);
});
test("演示用户页面丰富并可看详情，所有审计读取不发真实fetch", async () => {
  await render(<UserSafetyPage />);
  expect(host.textContent).toContain("演示数据"); expect(host.textContent).toContain("演示用户01");
  expect(host.querySelectorAll("tbody tr")).toHaveLength(10);
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "查看画像")!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("最近记录");
  expect(fetch).not.toHaveBeenCalled();
});
test("模拟卡片默认范围可看独立样例，设置不读取真实配置且无操作入口", async () => {
  await render(<CardAuditsPage />); expect(host.textContent).toContain("演示卡片"); expect(host.textContent).toContain("演示卡片审核");
  await render(<AuditSettingsPage />);
  expect(host.textContent).toContain("演示数据无需接入"); expect(host.textContent).not.toContain("已配置");
  expect([...host.querySelectorAll("button")].some(button => button.textContent === "验证连接" || button.textContent === "同步一批历史结果")).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
test("切回真实重新读取并清掉演示列表和详情，真实错误不回落fixture", async () => {
  await render(<UserSafetyPage />);
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "查看画像")!.click());
  await act(async () => setAuditDemo(false));
  expect(fetch).toHaveBeenCalled();
  expect((fetch as ReturnType<typeof vi.fn>).mock.calls.every(([url]) => !new URL(String(url), "http://localhost").pathname.includes("/users/"))).toBe(true);
  expect(host.textContent).not.toContain("演示用户01"); expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector('[aria-label="已同步"] p')?.textContent).toBe("4");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "unavailable", message: "真实读取失败" } }, { status: 503 })));
  await act(async () => setAuditDemo(true)); await act(async () => setAuditDemo(false));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("真实读取失败"); expect(host.textContent).not.toContain("演示用户");
});

test("退出演示记录详情不会向真实API发送模拟检测ID", async () => {
  await render(<CardAuditsPage />);
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "查看详情")!.click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => setAuditDemo(false));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect((fetch as ReturnType<typeof vi.fn>).mock.calls.every(([url]) => !new URL(String(url), "http://localhost").pathname.includes("/records/demo-"))).toBe(true);
  expect(host.textContent).toContain("卡片内容审核未接入");
});
