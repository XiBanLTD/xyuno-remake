// @vitest-environment jsdom
import "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditDashboardPage, AuditSettingsPage, ConversationAuditsPage, CardAuditsPage, UserSafetyPage } from "@/live/security-audit";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "audit-test", target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
const config = { revision: 1, enabled: false, start_at: "2026-12-01 16:29:38.185605+08", interval_minutes: 10, credential_configured: true, region: "cn-shanghai", resource_type: "multiModal", state: { status: "idle", next_page: 1, last_success_at: null, watermark: null } };
let host: HTMLDivElement, root: Root;
let calls: { url: string; init: RequestInit }[];
let writeFailure: "" | "network" | "conflict";
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  calls = []; writeFailure = ""; route.query = {}; route.patch.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (init.method !== "GET") {
      if (writeFailure === "network") throw new Error("offline");
      if (writeFailure === "conflict") return Response.json({ error: { code: "revision_conflict", message: "配置已变化" } }, { status: 409 });
      return Response.json({ ...config, ...JSON.parse(String(init.body)) });
    }
    if (url.includes("/settings")) return Response.json(config);
    if (url.includes("/records/")) return Response.json({ id: "r1", detection_request_id: "supplier-001", request_time: config.start_at, service_code: "query_security_check", risk_level: "high", content: "<script>用户文本</script>", scan_result: "{}", account_id: null, raw: {} });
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
  const input = [...document.querySelectorAll("label")].find(node => node.textContent?.includes(label))!.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
test("对话默认展示所有结果；未关联身份留空，详情纯文本显示供应商证据", async () => {
  await render(<ConversationAuditsPage />);
  expect(calls[0].url).toContain("kind=conversation_content");
  expect(host.textContent).toContain("未关联");
  expect(host.textContent).not.toContain("默认展示全部检测结果");
  await click("查看详情");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("supplier-001");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("<script>用户文本</script>");
  expect(document.querySelector("script")).toBeNull();
  await click("取消");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
test("看板使用真实汇总，缺失趋势不伪造；用户未关联明确空态", async () => {
  await render(<AuditDashboardPage />);
  expect(host.textContent).toContain("已同步检测记录7");
  expect(host.querySelector('[aria-label="业务关联"]')).toBeNull();
  expect(host.textContent).toContain("等待同步数据");
  await render(<UserSafetyPage />);
  expect(host.textContent).toContain("已关联行为趋势");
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
  expect(JSON.parse(String(write.init.body))).toEqual({ revision: 1, enabled: false, start_at: config.start_at, interval_minutes: 11 });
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
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "forbidden", message: "没有审计查看权限" } }, { status: 403 })));
  await render(<ConversationAuditsPage />);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("没有审计查看权限");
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
test("卡片未接入保留固定卡片范围，提供对话页签导航而不混入上下文", async () => {
  await render(<CardAuditsPage />);
  expect(calls[0].url).toContain("kind=card&");
  expect(host.textContent).toContain("卡片内容审核未接入");
  expect(host.querySelector("table")).toBeNull();
  expect(host.textContent).toContain("查看用户对话");
  expect(calls.some(call => call.url.includes("kind=card_context&"))).toBe(false);
  expect(host.textContent).not.toContain("记录范围");
});

test.each([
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
    await render(<AuditDashboardPage />);
    expect(calls.at(-1)?.url).toContain("start_date=2026-11-04&end_date=2026-12-03");
    expect(host.textContent).not.toContain("最近 30 天");
    expect(host.textContent).not.toContain("查看接入设置");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="筛选用户输入场景"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="查看内容合规检测结果"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label^="开始日期："]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-11-05"]:not([data-outside]) button')!.click());
    let query = new URL(calls.at(-1)!.url, "http://localhost").searchParams;
    expect(query.get("start_date")).toBe("2026-11-05"); expect(query.get("end_date")).toBe("2026-12-03");
    expect(query.get("scenario")).toBe("input"); expect(query.get("dimension")).toBe("contentModeration");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label^="结束日期："]')!.click());
    expect(document.querySelector<HTMLButtonElement>('[data-day="2026-12-04"]:not([data-outside]) button')!.disabled).toBe(true);
    await act(async () => document.querySelector<HTMLButtonElement>('[data-day="2026-12-02"]:not([data-outside]) button')!.click());
    query = new URL(calls.at(-1)!.url, "http://localhost").searchParams;
    expect(query.get("end_date")).toBe("2026-12-02"); expect(query.get("scenario")).toBe("input"); expect(query.get("dimension")).toBe("contentModeration");
  } finally { vi.useRealTimers(); }
});

test("设置用真实汇总显示紧凑关联质量，缺失值不伪造成功", async () => {
  await render(<AuditSettingsPage />);
  expect(calls.some(call => call.url.includes("/dashboard?dimension=all&scenario=all"))).toBe(true);
  const association = host.querySelector('[aria-label="数据关联"]')!;
  expect(association.textContent).toContain("待关联日志7"); expect(association.textContent).toContain("关联覆盖0.0%");
  expect(association.textContent).toContain("对话关联—");
});

const route = vi.hoisted(() => ({ query: {} as Record<string, string>, patch: vi.fn() }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => [route.query, route.patch] }));

test("record_id深链直接读取具体详情，关闭仅清除详情参数", async () => {
  route.query = { record_id: "r1", q: "保留条件" };
  await render(<ConversationAuditsPage />);
  expect(calls.some(call => call.url.endsWith("/records/r1"))).toBe(true);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("supplier-001");
  await click("取消");
  expect(route.patch).toHaveBeenCalledWith({ record_id: undefined });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});


test("接入设置只读取运行配置，不再加载分析汇总", async () => {
  await render(<AuditSettingsPage />);
  expect(calls.some(call => call.url.includes("/settings"))).toBe(true);
  expect(calls.some(call => call.url.includes("/dashboard"))).toBe(false);
});
