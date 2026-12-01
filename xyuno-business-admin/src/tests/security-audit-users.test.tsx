// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditUsersPage } from "@/live/security-audit-users";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "safety-test", target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@/live/domains/analytics/dashboard-trend", () => ({ DashboardTrend: ({ items }: { items: unknown[] }) => <div data-testid="behavior-trend" data-points={JSON.stringify(items)} /> }));
const user = { account_id: "account-a", tenant_id: "tenant-a", record_count: 6, risk_count: 2, risk_rate: 1 / 3, active_days: 2, last_detected_at: "2026-12-01T10:00:00Z", input_count: 4, output_count: 2, unknown_count: 0, top_labels: [{ label: "合规风险", count: 2 }] };
const linked = { visibility: { unlinked: true }, items: [user], total: 1, page: 1, page_size: 20, summary: { record_count: 8, linked_count: 6, unlinked_count: 2, participant_count: 1, linked_risk_count: 2, risk_rate: 1 / 3 }, trend: [{ date: "2026-11-30", total: null, risk_count: null, active_users: null, observed: false, complete: false }, { date: "2026-12-01", total: 6, risk_count: 2, active_users: 1, observed: true, complete: false }], stages: [{ id: "input", total: 4, risk_count: 1 }, { id: "output", total: 2, risk_count: 1 }, { id: "unknown", total: 0, risk_count: 0 }] };
const unlinked = { ...linked, items: [], total: 0, summary: { record_count: 4, linked_count: 0, unlinked_count: 4, participant_count: 0, linked_risk_count: 0, risk_rate: null }, trend: [], stages: [] };
let host: HTMLDivElement, root: Root, calls: URL[];
let respond: (url: URL) => Promise<Response>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); calls = [];
  respond = async url => Response.json(url.pathname.includes("/users/") ? { user, trend: linked.trend, stages: linked.stages, top_labels: user.top_labels } : unlinked);
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => { const url = new URL(raw, "http://localhost"); calls.push(url); return respond(url); }));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = () => act(async () => { root.render(<AuditUsersPage />); });
const click = (text: string) => act(async () => {
  const button = [...document.querySelectorAll("button")].find(button => button.textContent === text)!; button.click();
});
const metric = (name: string) => host.querySelector(`[aria-label="${name}"] p`)?.textContent;

test("真实全未关联范围展示4/0/4/0，不把全局风险或未关联记录臆造为个人行为", async () => {
  await render();
  expect(["已同步", "已关联", "待关联", "关联用户"].map(metric)).toEqual(["4", "0", "4", "0"]);
  expect(host.querySelector('[data-testid="behavior-trend"]')).toBeNull();
  expect(host.querySelector('[aria-label="已关联行为趋势"]')?.textContent).toContain("0 次检测 · 0 次风险");
  expect(host.querySelector('[aria-label="审核场景分布"]')?.textContent).toContain("风险检出率—");
  expect(host.querySelector('[aria-label="用户安全行为列表"]')).toBeNull();
  expect(host.textContent).toContain("暂无已关联用户数据");
});
test("已关联群体与用户详情使用后端趋势，null缺口保留；详情身份携带租户", async () => {
  respond = async url => Response.json(url.pathname.includes("/users/") ? { user, trend: linked.trend, stages: linked.stages, top_labels: user.top_labels } : linked);
  await render();
  expect(metric("关联用户")).toBe("1");
  expect(host.querySelector("table")?.textContent).toContain("account-a");
  expect(host.querySelector("table")?.textContent).toContain("33.3%");
  const points = JSON.parse(host.querySelector('[data-testid="behavior-trend"]')!.getAttribute("data-points")!);
  expect(points[0].total).toBeNull();
  await click("查看画像");
  expect(calls.at(-1)?.pathname).toContain("/users/account-a");
  expect(calls.at(-1)?.searchParams.get("tenant_id")).toBe("tenant-a");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("用户安全行为");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("合规风险");
  await click("关闭"); expect(document.querySelector('[role="dialog"]')).toBeNull();
});
test("搜索与风险筛选在服务端执行并重置分页，覆盖汇总不取当前页相加", async () => {
  respond = async () => Response.json({ ...linked, total: 41, summary: { ...linked.summary, record_count: 248, linked_count: 246, participant_count: 41 } });
  await render();
  await click("下一页"); expect(calls.at(-1)?.searchParams.get("page")).toBe("2");
  const input = host.querySelector("input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "account-a"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await click("查询");
  expect(calls.at(-1)?.searchParams.get("q")).toBe("account-a");
  expect(calls.at(-1)?.searchParams.get("page")).toBe("1");
  await chooseSelect(host.querySelector('[role="combobox"]')!, "risk");
  expect(calls.at(-1)?.searchParams.get("risk")).toBe("risk");
  expect(metric("已同步")).toBe("248");
  expect(metric("已关联")).toBe("246");
});
test("用户分析无权限与详情越权显示真实错误，不伪装成功空态", async () => {
  respond = async () => Response.json({ error: { code: "forbidden", message: "没有用户分析权限" } }, { status: 403 });
  await render();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("没有用户分析权限");
  expect(metric("已同步")).toBe("—");
  expect(host.textContent).not.toContain("暂无已关联用户数据");
});

test("用户详情越权按404展示，保留请求的租户身份且可直接关闭", async () => {
  respond = async url => url.pathname.includes("/users/") ? Response.json({ error: { code: "not_found", message: "用户画像不存在或不可访问" } }, { status: 404 }) : Response.json(linked);
  await render(); await click("查看画像");
  expect(calls.at(-1)?.searchParams.get("tenant_id")).toBe("tenant-a");
  expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("不存在或不可访问");
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("合规风险");
  await click("关闭"); expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("租户视角不显示无权查看的全局待关联指标", async () => {
  const { unlinked_count: _private, ...summary } = linked.summary;
  respond = async () => Response.json({ ...linked, visibility: { unlinked: false }, summary });
  await render();
  expect(host.querySelector('[aria-label="待关联"]')).toBeNull();
  expect(metric("已同步")).toBe("8");
  expect(metric("关联用户")).toBe("1");
});
