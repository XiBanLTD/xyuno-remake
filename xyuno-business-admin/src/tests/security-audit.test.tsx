// @vitest-environment jsdom
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditDashboardPage, AuditSettingsPage, ConversationAuditsPage, CardAuditsPage, UserSafetyPage } from "@/live/security-audit";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "audit-test", profile: auth.profile, target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
const notifications = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: notifications }));
const auth = vi.hoisted(() => ({profile: {role: "admin", permissions: [] as string[]}}));
const config = { revision: 1, enabled: false, start_at: "2026-12-01 16:29:38.185605+08", interval_minutes: 10, credential_configured: true, region: "cn-shanghai", resource_type: "multiModal", state: { status: "idle", next_page: 1, last_success_at: null, watermark: null } };
let host: HTMLDivElement, root: Root;
let calls: { url: string; init: RequestInit }[];
let writeFailure: "" | "network" | "conflict";
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  calls = []; writeFailure = ""; auth.profile.permissions = []; route.query = {}; route.patch.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (init.method !== "GET") {
      if (writeFailure === "network") throw new Error("offline");
      if (writeFailure === "conflict") return Response.json({ error: { code: "revision_conflict", message: "配置已变化" } }, { status: 409 });
      return Response.json({ ...config, ...JSON.parse(String(init.body)) });
    }
    if (url.includes("/settings")) return Response.json(config);
    if (url.endsWith("/records/r1/content")) return Response.json({ id: "r1", content: "<script>已授权的用户文本</script>" });
    if (url.includes("/records/")) return Response.json({ id: "r1", content_available: true, detection_request_id: "supplier-001", request_time: config.start_at, service_code: "query_security_check", risk_level: "high", content: "<script>用户文本</script>", scan_result: "{}", account_id: null, raw: {} });
    if (url.includes("/records?")) return Response.json({ items: [{ id: "r1", detection_request_id: "supplier-001", request_time: config.start_at, service_code: "query_security_check", risk_level: "high", account_id: null }], total: 1, page: 1, page_size: 20 });
    if (url.includes("/users")) return Response.json({ items: [], total: 0, page: 1, page_size: 20, summary: { record_count: 0, linked_count: 0, unlinked_count: 0, participant_count: 0, linked_risk_count: 0, risk_rate: null }, trend: [], stages: [] });
    return Response.json({ total: 7, risk_count: 2, linked_count: 0, unlinked_count: 7, by_service: [], by_risk: [], state: config.state });
  }));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = (page: React.ReactNode) => act(async () => { root.render(page); });
const click = (text: string) => act(async () => {
  const button = [...document.querySelectorAll("button")].find(node => node.textContent === text);
  if (!button) throw new Error("找不到按钮：" + text);
  button.click();
});
const fill = (label: string, value: string) => act(async () => {
  const field = [...document.querySelectorAll("label")].find(node => node.textContent?.includes(label))!;
  const input = field.querySelector("input") ?? document.getElementById(field.htmlFor)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
test("普通对话详情保留证据编号，原文经过独立授权后才显示", async () => {
  await render(<ConversationAuditsPage />);
  expect(calls[0].url).toContain("kind=conversation_content");
  expect(host.textContent).toContain("未关联");
  expect(host.textContent).not.toContain("默认展示全部检测结果");
  await click("查看详情");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("supplier-001");
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("<script>用户文本</script>");
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("查看审核原文");
  expect(calls.some(call => call.url.endsWith("/content"))).toBe(false);
  auth.profile.permissions = ["product.security-audit.content"];
  await render(<ConversationAuditsPage />);
  expect(calls.some(call => call.url.endsWith("/content"))).toBe(false);
  await click("查看审核原文");
  expect(calls.filter(call => call.url.endsWith("/content"))).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("<script>已授权的用户文本</script>");
  expect(document.querySelector("script")).toBeNull();
  await click("关闭");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
test("看板使用真实汇总，缺失趋势不伪造；用户未关联明确空态", async () => {
  await render(<AuditDashboardPage />);
  expect(host.textContent).toContain("已同步检测记录7");
  expect(host.querySelector('[aria-label="业务关联"]')).toBeNull();
  expect(host.textContent).toContain("等待同步数据");
  await render(<UserSafetyPage />);
  const trend = host.querySelector('[aria-label="审核与云检测风险趋势"]')!;
  expect(trend.querySelector("h2")?.textContent).toBe("审核与云检测风险趋势");
  expect(trend.textContent).toContain("0 条审核记录 · 云检出风险 —（无云检测样本）");
  expect(trend.textContent).toContain("所选范围暂无审核记录");
  await chooseSelect(trend.querySelector('[aria-label="趋势统计范围"]')!, "linked");
  expect(trend.querySelector("h2")?.textContent).toBe("已关联用户审核趋势");
  expect(trend.textContent).toContain("0 条已关联审核 · 云检出风险 —（无云检测样本）");
  expect(trend.textContent).toContain("暂无已关联用户数据");
  expect(host.querySelectorAll('table[aria-label="用户安全行为列表"] tbody tr')).toHaveLength(0);
  expect(host.textContent).toContain("暂无已关联用户数据");
});
test("设置未改直接关闭、改动继续编辑、改回原值直接关闭及放弃后重开", async () => {
  await render(<AuditSettingsPage />); await click("编辑同步设置"); await click("取消");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click("编辑同步设置"); await fill("追平后检查间隔", "11"); await click("取消");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("有未保存的修改");
  await click("继续编辑");
  expect((document.querySelector('input[type="number"]') as HTMLInputElement).value).toBe("11");
  await fill("追平后检查间隔", "10"); await click("取消");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click("编辑同步设置"); await fill("追平后检查间隔", "11"); await click("取消"); await click("放弃修改");
  await click("编辑同步设置");
  expect((document.querySelector('input[type="number"]') as HTMLInputElement).value).toBe("10");
});
test("设置保存使用revision且无凭据；冲突保留输入并停止重复提交", async () => {
  await render(<AuditSettingsPage />); await click("编辑同步设置"); await fill("追平后检查间隔", "11");
  writeFailure = "conflict"; await click("保存设置");
  const write = calls.find(call => call.init.method === "PATCH")!;
  expect(JSON.parse(String(write.init.body))).toEqual({ revision: 1, enabled: false, start_at: config.start_at, interval_minutes: 11, schedule_mode: "interval", daily_time: "02:00" });
  expect((document.querySelector('input[type="number"]') as HTMLInputElement).value).toBe("11");
  expect([...document.querySelectorAll("button")].find(node => node.textContent === "保存设置")?.disabled).toBe(true);
});
test("同步结果未知关闭受限，核实时只读取状态，不重复同步", async () => {
  await render(<AuditSettingsPage />); await click("同步一批历史结果");
  writeFailure = "network"; await click("确认执行");
  expect([...document.querySelectorAll("button")].find(node => node.textContent === "取消")?.disabled).toBe(true);
  await click("核实同步状态");
  expect(calls.filter(call => call.init.method === "POST")).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).toContain("此次未再次触发同步");
});
test("读取无权限不能变成成功空列表", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "permission_denied", message: "没有审计查看权限" } }, { status: 403 })));
  await render(<ConversationAuditsPage />);
  expect(notifications.error).toHaveBeenCalledWith("没有审计查看权限", expect.any(Object));
  expect(host.textContent).not.toContain("没有审计查看权限");
  expect(host.textContent).not.toContain("暂无已同步的检测记录");
});

test("历史起始时间按北京时间展示，数据库微秒不造成初始脏态；保存成功直接关闭", async () => {
  await render(<AuditSettingsPage />); await click("编辑同步设置");
  const input = document.querySelector('input[aria-describedby="audit-start-help"]') as HTMLInputElement;
  expect(input.value).toBe("2026-12-01 16:29:38");
  expect([...document.querySelectorAll("button")].find(node => node.textContent === "保存设置")?.disabled).toBe(true);
  await fill("追平后检查间隔", "12"); await click("保存设置");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  const write = calls.find(call => call.init.method === "PATCH")!;
  expect(JSON.parse(String(write.init.body)).start_at).toBe(config.start_at);
});

test("北京时间文本严格校验日期，恢复显示原值保留原始精度且不算修改", async () => {
  await render(<AuditSettingsPage />); await click("编辑同步设置");
  await fill("历史起始时间", "2026-02-30 16:29:38"); await click("保存设置");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("请输入有效的历史起始时间");
  expect(calls.some(call => call.init.method === "PATCH")).toBe(false);
  await fill("历史起始时间", "2026-12-01 16:29:38"); await click("取消");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

test("设置展示后台调度、凭据状态和只读范围；未配置不冒充连接成功", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...config, credential_configured: false, health: { scheduler_enabled: false } })));
  await render(<AuditSettingsPage />);
  expect(host.querySelector('[aria-label="连接概况"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="同步调度"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="运行健康"]')).not.toBeNull();
  expect(host.textContent).toContain("未配置");
  expect(host.textContent).not.toContain("页面关闭后仍由服务端执行");
  expect(host.querySelector("details")?.open).toBe(false);
  expect(host.textContent).not.toContain("本次连接已验证");
  expect(host.querySelector("details")?.open).toBe(false);
  expect([...host.querySelectorAll("button")].find(node => node.textContent === "验证连接")?.disabled).toBe(true);
});
test("卡片使用业务名称并保留发布审核状态", async () => {
  const record = { id: "local-card-review:r1", service_code: "card_publication_review", request_time: config.start_at, risk_level: null, raw: { status: "approved", provider_scan: false }, card_id: "work-1", account_id: "account-1" };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [record], total: 1, page: 1, page_size: 20 })));
  await render(<CardAuditsPage />);
  expect(host.querySelector("table")?.textContent).toContain("发布审核");
  expect(host.textContent).not.toContain("本地历史");
  expect(host.querySelector("table")?.textContent).toContain("已通过");
  expect(host.querySelector("table")?.textContent).not.toContain("无风险");
  expect(host.textContent).not.toContain("卡片内容审核未接入");
});

test.each([
  ...["query_security_check_cb", "qwen_query_check", "qwen_query_check_pro", "bl_query_guard", "bl_query_guard_pro"].map(code => [code, "用户输入"]),
  ...["response_security_check_cb", "response_security_check_hp", "qwen_response_check", "qwen_response_check_pro", "bl_response_guard", "bl_response_guard_pro"].map(code => [code, "模型输出"]),
  ["query_security_check", "用户输入"], ["query_security_check_pro", "用户输入"],
  ["response_security_check", "模型输出"], ["response_security_check_pro", "模型输出"],
])("标准及pro检测服务使用一致中文场景（%s）", async (service, scene) => {
  const record = { id: "r1", service_code: service, request_time: config.start_at, risk_level: "none", account_id: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/records/") ? record : { items: [record], total: 1, page: 1, page_size: 20 })));
  await render(<ConversationAuditsPage />);
  expect(host.querySelector("table")?.textContent).toContain("AI 安全护栏");
  expect(host.querySelector("table")?.textContent).toContain(scene);
  expect(host.querySelector("table")?.textContent).not.toContain(service);
  await click("查看详情");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(service);
});


test("日期范围按北京时间传真实查询，改变日期保留场景和维度并限制未来日期", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T17:00:00Z"));
  try {
    const historyQuery = () => calls.filter(call => new URL(call.url, "http://localhost").pathname.endsWith("/dashboard")).at(-1)!.url;
    await render(<AuditDashboardPage />);
    const liveRequest = calls.find(call => new URL(call.url, "http://localhost").pathname.endsWith("/dashboard/metrics"))!;
    const live = new URL(liveRequest.url, "http://localhost").searchParams;
    expect(live.get("from")).toBe("2026-12-01T17:00:00.000Z");
    expect(live.get("to")).toBe("2026-12-02T17:00:00.000Z");
    const period = host.querySelector('[role="combobox"][aria-label="统计时间"]')!;
    await chooseSelect(period, "30d");
    expect(historyQuery()).toContain("start_date=2026-11-04&end_date=2026-12-03");
    await chooseSelect(period, "custom");
    expect(host.textContent).not.toContain("查看接入设置");
    await chooseSelect(host.querySelector('[role="combobox"][aria-label="审核场景"]')!, "input");
    let query = new URL(historyQuery(), "http://localhost").searchParams;
    expect(query.get("scenario")).toBe("input"); expect(query.get("dimension")).toBe("all");
    await chooseSelect(host.querySelector('[role="combobox"][aria-label="检测分类"]')!, "contentModeration");
    query = new URL(historyQuery(), "http://localhost").searchParams;
    expect(query.get("scenario")).toBe("input"); expect(query.get("dimension")).toBe("contentModeration");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label^="开始日期："]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-11-05"]:not([data-outside]) button')!.click());
    query = new URL(historyQuery(), "http://localhost").searchParams;
    expect(query.get("start_date")).toBe("2026-11-05"); expect(query.get("end_date")).toBe("2026-12-03");
    expect(query.get("scenario")).toBe("input"); expect(query.get("dimension")).toBe("contentModeration");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label^="结束日期："]')!.click());
    const futureDay = document.querySelector<HTMLButtonElement>('[data-day="2026-12-04"]:not([data-outside]) button')!;
    expect(futureDay.disabled).toBe(true);
    const requestCount = calls.length;
    await act(async () => futureDay.click());
    expect(calls).toHaveLength(requestCount);
    await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-12-02"]:not([data-outside]) button')!.click());
    query = new URL(historyQuery(), "http://localhost").searchParams;
    expect(query.get("end_date")).toBe("2026-12-02"); expect(query.get("scenario")).toBe("input"); expect(query.get("dimension")).toBe("contentModeration");
  } finally { vi.useRealTimers(); }
});

test("接入设置只读取运行配置，不再加载分析汇总", async () => {
  await render(<AuditSettingsPage />);
  expect(calls.some(call => call.url.includes("/settings"))).toBe(true);
  expect(calls.some(call => call.url.includes("/dashboard"))).toBe(false);
});

const route = vi.hoisted(() => ({ query: {} as Record<string, string>, patch: vi.fn() }));
vi.mock("@/live/infra/query", async () => {
  const {useState}=await import("react");
  return {useQuery:()=>{const [query,setQuery]=useState(route.query);return [query,(patch:Record<string,string|undefined>)=>{route.patch(patch);setQuery(previous=>({...previous,...patch} as Record<string,string>));}];}};
});

test("record_id深链直接读取具体详情，关闭仅清除详情参数", async () => {
  route.query = { record_id: "r1", q: "保留条件" };
  await render(<ConversationAuditsPage />);
  expect(calls.some(call => call.url.endsWith("/records/r1"))).toBe(true);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("supplier-001");
  await click("关闭");
  expect(route.patch).toHaveBeenCalledWith({ record_id: undefined });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});


test("常用间隔与数字输入共享设置，恢复原值无脏态，范围校验沿用后端边界", async () => {
  await render(<AuditSettingsPage />); await click("编辑同步设置");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("并非每天的执行时刻");
  const select = () => document.querySelector('[role="combobox"][aria-label="常用检查间隔"]')!;
  await chooseSelect(select(), "30");
  expect(document.querySelector<HTMLInputElement>('#audit-interval')?.value).toBe("30");
  await fill("追平后检查间隔", "17");
  expect(select().textContent).toContain("自定义");
  for (const value of ["0", "1441", "1.5"]) {
    await fill("追平后检查间隔", value); await click("保存设置");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("1 至 1440");
  }
  expect(calls.some(call => call.init.method === "PATCH")).toBe(false);
  await chooseSelect(select(), "10"); await click("取消");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});


test.each([
  [null, "-", null],
  ["incomplete_provider_page", "供应商返回的分页记录不完整", "供应商返回的分页记录不完整，已保留同步位置，请核实后继续。"],
  ["unknown_private_error", "同步未完成", "同步未完成，请稍后刷新或检查接入配置。"],
])("同步任务失败原因使用真实错误码，空值为短横线且不暴露未知内容（%s）", async (last_error, summary, detail) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...config, enabled: true, state: { ...config.state, last_error }, health: { status: "scheduled" } })));
  await render(<AuditSettingsPage />);
  const table = host.querySelector('table[aria-label="同步任务"]')!;
  const headers = [...table.querySelectorAll("thead th")];
  const index = headers.findIndex(header => header.textContent === "失败原因");
  expect(index).toBeGreaterThan(-1);
  const cell = table.querySelectorAll("tbody tr")[0].querySelectorAll("td")[index];
  expect(cell.textContent).toBe(summary);
  expect(cell.querySelector("span")?.getAttribute("title") ?? null).toBe(detail);
  expect(host.textContent).not.toContain("unknown_private_error");
  expect(host.querySelector('[aria-label="运行健康"] [data-slot="badge"]')).toBeNull();
});


test("每日与分钟模式可选，历史起点为高级设置，保存保留revision及原始起点", async () => {
  await render(<AuditSettingsPage />); await click("编辑同步设置");
  const dialog = document.querySelector('[role="dialog"]')!;
  const advanced = dialog.querySelector("details")!;
  expect(advanced.open).toBe(false);
  await act(async () => advanced.querySelector("summary")!.click());
  expect([...document.querySelectorAll("button")].find(node => node.textContent === "保存设置")?.disabled).toBe(true);
  const mode = () => document.querySelector('[role="combobox"][aria-label="同步模式"]')!;
  await chooseSelect(mode(), "daily");
  expect(dialog.querySelector('input[type="number"]')).toBeNull();
  const input = dialog.querySelector('input[type="time"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "08:30"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await click("保存设置");
  const write = calls.find(call => call.init.method === "PATCH")!;
  expect(JSON.parse(String(write.init.body))).toEqual({ revision: 1, enabled: false, start_at: config.start_at, interval_minutes: 10, schedule_mode: "daily", daily_time: "08:30" });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("暂停后保留成功同步证据和已完成水位，不展示虚构的当前批次", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...config, state: { ...config.state, watermark: "2026-12-02T01:00:00Z", last_success_at: "2026-12-02T01:02:00Z" }, health: { status: "disabled" } })));
  await render(<AuditSettingsPage />);
  expect(host.textContent).toContain("最近同步已验证连接");
  expect(host.textContent).toContain("已完成上次查询范围");
  expect(host.textContent).toContain("自动同步已暂停");
  expect(host.textContent).not.toContain("尚未开始");
  expect(host.textContent).not.toContain("总量未知");
});

test("同步活动窗口显示真实查询范围和页码", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...config, state: { ...config.state, status: "running", window_start: "2026-12-01T00:00:00Z", window_end: "2026-12-02T00:00:00Z", next_page: 3 } })));
  await render(<AuditSettingsPage />);
  expect(host.textContent).toContain("第 3 页");
  expect(host.textContent).toContain("同步中");
  expect(host.textContent).not.toContain("已完成上次查询范围");
});
