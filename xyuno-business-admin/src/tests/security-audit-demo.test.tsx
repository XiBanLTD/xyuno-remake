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
beforeEach(() => { detailRoute.query = {}; detailRoute.patch.mockClear(); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); setAuditDemo(true); vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [], total: 0, visibility: { unlinked: true }, summary: { record_count: 4, linked_count: 0, unlinked_count: 4, participant_count: 0 } }))); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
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
  for(const record of detail.recent_records as Record<string,unknown>[]){expect(record).not.toHaveProperty('content');expect(record).not.toHaveProperty('raw');if(String(record.service_code).startsWith('query_'))expect(String(record.input_summary).length).toBeLessThanOrEqual(120);else expect(record.input_summary).toBeNull();}
  expect((detail.by_risk as Record<string, number>[]).reduce((sum, item) => sum + item.count, 0)).toBe(user.record_count);
});
test("演示用户页面丰富并可看详情，所有审计读取不发真实fetch", async () => {
  await render(<UserSafetyPage />);
  expect(host.textContent).not.toContain("演示数据"); expect(host.textContent).toContain("周末慢跑");
  expect(host.querySelectorAll("tbody tr")).toHaveLength(10);
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "查看画像")!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("最近记录");
  expect(fetch).not.toHaveBeenCalled();
});
test("模拟卡片可看独立样例，设置完整展示只读任务且不读取真实配置", async () => {
  await render(<CardAuditsPage />); expect(host.textContent).toContain("周末出行清单"); expect(host.textContent).toContain("卡片内容审核");
  await render(<AuditSettingsPage />);
  expect(host.textContent).not.toContain("演示数据"); expect(host.textContent).not.toContain("演示连接");
  for (const name of ["连接概况", "同步调度", "运行健康", "同步任务", "审计能力"]) expect(host.querySelector(`[aria-label="${name}"]`)).not.toBeNull();
  for (const text of ["验证连接", "编辑同步设置", "同步一批历史结果"]) expect([...host.querySelectorAll("button")].find(button => button.textContent === text)?.disabled).toBe(false);
  expect(host.querySelector('[aria-label="审计能力"]')?.textContent).toContain("检测记录");
  expect(host.textContent).not.toContain("高级说明");
  expect(host.textContent).toContain("已配置"); expect(host.textContent).toContain("等待下次调度"); expect(host.textContent).toContain("已追平");
  expect(fetch).not.toHaveBeenCalled();
});
test("切回真实重新读取并清掉演示列表和详情，真实错误不回落fixture", async () => {
  await render(<UserSafetyPage />);
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "查看画像")!.click());
  await act(async () => setAuditDemo(false));
  expect(fetch).toHaveBeenCalled();
  expect((fetch as ReturnType<typeof vi.fn>).mock.calls.every(([url]) => !new URL(String(url), "http://localhost").pathname.includes("/users/"))).toBe(true);
  expect(host.textContent).not.toContain("周末慢跑"); expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector('[aria-label="已同步"] p')?.textContent).toBe("4");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "unavailable", message: "真实读取失败" } }, { status: 503 })));
  await act(async () => setAuditDemo(true)); await act(async () => setAuditDemo(false));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("真实读取失败"); expect(host.textContent).not.toContain("周末慢跑");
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

test('演示日期范围统一裁剪指标和趋势，覆盖外为缺失，QPS只给模拟观测',()=>{
 const full=auditDemoRead('/dashboard'),period=full.period as {start_at:string;end_at:string};
 const first=Date.parse(period.start_at),date=(timestamp:number)=>new Date(timestamp+8*3600000).toISOString().slice(0,10);
 const from=date(first+3*86400000),to=date(first+6*86400000);
 const selected=auditDemoRead(`/dashboard?start_date=${from}&end_date=${to}&dimension=contentModeration&scenario=input`);
 const expected=auditDemoRecords.filter(r=>Date.parse(r.request_time)>=first+3*86400000&&Date.parse(r.request_time)<first+7*86400000&&'contentModeration' in r.checks&&r.service_code.startsWith('query_'));
 expect(selected.total).toBe(expected.length);expect(selected.linked_count).toBe(expected.filter(r=>r.account_id).length);
 expect(selected.trend).toHaveLength(4);expect(selected.qps_trend).toHaveLength(4);
 expect((selected.trend as {total:number}[]).reduce((sum,p)=>sum+p.total,0)).toBe(expected.length);
 const outside=auditDemoRead(`/dashboard?start_date=${date(first-2*86400000)}&end_date=${date(first-86400000)}`);
 expect(outside.total).toBe(0);expect((outside.trend as {total:number|null}[]).every(p=>p.total===null)).toBe(true);
 expect((outside.qps_trend as {qps:number|null;observed:boolean}[]).every(p=>p.qps===null&&!p.observed)).toBe(true);
 expect(outside.capacity).toEqual({current_qps:null,qps_limit:null});
 expect(()=>auditDemoRead('/dashboard?start_date=2026-02-30&end_date=2026-03-01')).toThrow();
 expect(()=>auditDemoRead(`/dashboard?start_date=${from}`)).toThrow();
});

const detailRoute = vi.hoisted(() => ({ query: {} as Record<string, string>, patch: vi.fn() }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => [detailRoute.query, detailRoute.patch] }));

test("卡片深链使用fixture详情，切换来源不向真实接口发送样例ID", async () => {
  const card = auditDemoRecords.find(row => row.object_type === "card")!;
  detailRoute.query = { record_id: String(card.id) };
  await render(<CardAuditsPage />);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(String(card.id));
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => setAuditDemo(false));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(detailRoute.patch).toHaveBeenCalledWith({ record_id: undefined });
  expect(vi.mocked(fetch).mock.calls.some(call => String(call[0]).includes(String(card.id)))).toBe(false);
});


test("同步概况、设置及任务使用一致的过去时间，内容与导出无占位文案", () => {
  const dashboard = auditDemoRead("/dashboard"), settings = auditDemoRead("/settings");
  expect(dashboard.state).toEqual(settings.state);
  expect(dashboard.health).toEqual(settings.health);
  expect(dashboard.sync_trend).toBe(settings.sync_trend);
  const state = dashboard.state as Record<string, unknown>;
  const health = dashboard.health as Record<string, unknown>;
  expect(state.enabled).toBe(true);
  expect(health.credential_configured).toBe(true);
  expect(health.scheduler_enabled).toBe(true);
  const watermark = Date.parse(String(state.watermark)), lastSuccess = Date.parse(String(state.last_success_at));
  expect(Math.max(...auditDemoRecords.map(record => Date.parse(record.request_time)))).toBeLessThanOrEqual(watermark);
  expect(Math.max(...auditDemoRecords.map(record => Date.parse(String(record.synced_at))))).toBeLessThanOrEqual(watermark);
  expect(watermark).toBeLessThan(lastSuccess);
  expect(lastSuccess).toBeLessThanOrEqual(Date.now());
  expect(Date.now() - lastSuccess).toBeLessThan(5 * 60000);
  const tasks = settings.tasks as Record<string, unknown>[];
  expect(tasks[0].position).toBe(state.watermark);
  expect(tasks[0].last_success).toBe(state.last_success_at);
  expect(state.window_start).toBeNull();
  const syncTrend = settings.sync_trend as { bucket_start: string; synced_count: number }[];
  expect(syncTrend).toHaveLength(24);
  for (const point of syncTrend) {
    const begin = Date.parse(point.bucket_start);
    expect(begin + 3600000).toBeLessThanOrEqual(watermark);
    expect(point.synced_count).toBe(auditDemoRecords.filter(record => Date.parse(String(record.synced_at)) >= begin && Date.parse(String(record.synced_at)) < begin + 3600000).length);
  }
  for (const item of [auditDemoRecords, auditDemoRead("/records/export"), auditDemoRead("/users/export")]) {
    expect(JSON.stringify(item)).not.toMatch(/演示|虚构|样例|示例|demo_card_scan|demo_unknown/);
  }
  expect(auditDemoRead("/records/export").filename).toBe("安全审计记录.csv");
});


test("本地设置验证、保存及同步隔离网络并保留关闭守卫", async () => {
  vi.useFakeTimers();
  const click = async (name: string) => act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === name)!.click());
  const settle = async () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  const change = async (value: string) => act(async () => { const input = document.querySelector('input[type="number"]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
  try {
    await render(<AuditSettingsPage />);
    await click("验证连接"); expect(host.textContent).toContain("处理中…");
    await settle(); expect(host.textContent).toContain("连接验证成功");
    await click("编辑同步设置"); await change("13"); await click("取消");
    expect(document.body.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
    await click("继续编辑"); expect(document.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe("13");
    await click("保存设置"); await settle(); expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click("编辑同步设置"); expect(document.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe("13");
    await change("14"); await click("取消"); await click("放弃修改");
    await click("编辑同步设置"); expect(document.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe("13");
    await change("14"); await change("13"); await click("取消"); expect(document.querySelector('[role="dialog"]')).toBeNull();
    const before = (auditDemoRead("/settings").tasks as unknown[]).length;
    await click("同步一批历史结果"); expect(host.textContent).toContain("同步中");
    await act(async () => { await vi.advanceTimersByTimeAsync(350); }); expect(host.textContent).toContain("50%");
    await settle(); expect(host.textContent).toContain("本批新增 0 条记录");
    const settings = auditDemoRead("/settings"); expect((settings.tasks as unknown[]).length).toBe(before + 1);
    expect((settings.state as Record<string, unknown>).status).toBe("idle"); expect(fetch).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
