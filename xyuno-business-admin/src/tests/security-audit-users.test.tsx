// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditUsersPage } from "@/live/security-audit-users";
const navigation = vi.hoisted(() => ({ search: {} as Record<string,string>, patch: vi.fn(), profile: {} as Record<string,unknown> }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => [navigation.search, navigation.patch] }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "safety-test", profile: navigation.profile, target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children, search, params, ...props }: { children: React.ReactNode; search?: Record<string, string>; params?: Record<string, string> }) => <a {...props} href={"/" + params?.module + "?" + new URLSearchParams(search)}>{children}</a> }));
vi.mock("@/live/domains/analytics/dashboard-trend", () => ({ DashboardTrend: ({ items, fields, renderHeader }: { items: unknown[]; fields: string[]; renderHeader?: (legend: React.ReactNode) => React.ReactNode }) => <>{renderHeader?.(null)}<div data-testid="behavior-trend" data-fields={JSON.stringify(fields)} data-points={JSON.stringify(items)} /></> }));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  LineChart: ({ data, children }: { data: unknown[]; children: React.ReactNode }) => <div data-mini-points={JSON.stringify(data)}>{children}</div>,
  Line: ({ connectNulls }: { connectNulls: boolean }) => <span data-connect-nulls={String(connectNulls)} />,
  CartesianGrid: () => null, XAxis: () => null,
  Tooltip: ({ filterNull, formatter, labelFormatter }: { filterNull: boolean; formatter: (value: unknown) => string[]; labelFormatter: (date: string) => string }) => <span data-tooltip-null={JSON.stringify(formatter(null))} data-tooltip-zero={JSON.stringify(formatter(0))} data-filter-null={String(filterNull)} data-tooltip-date={labelFormatter("2026-12-01")} />,
}));
const notifications = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: notifications }));
const user = { account_id: "account-a", tenant_id: "tenant-a", record_count: 6, risk_count: 2, risk_rate: 1 / 3, active_days: 2, last_detected_at: "2026-12-01T10:00:00Z", input_count: 4, output_count: 2, unknown_count: 0, top_labels: [{ label: "合规风险", count: 2 }] };
const linked = { visibility: { unlinked: true }, items: [user], total: 1, page: 1, page_size: 20, summary: { record_count: 8, linked_count: 6, unlinked_count: 2, participant_count: 1, linked_risk_count: 2, risk_rate: 1 / 3 }, trend: [{ date: "2026-11-30", total: null, risk_count: null, active_users: null, observed: false, complete: false }, { date: "2026-12-01", total: 6, risk_count: 2, active_users: 1, observed: true, complete: false }], stages: [{ id: "input", total: 4, risk_count: 1 }, { id: "output", total: 2, risk_count: 1 }, { id: "unknown", total: 0, risk_count: 0 }] };
Object.assign(linked, { overall_trend: linked.trend, cloud_stages: linked.stages });
const unlinked = { ...linked, items: [], total: 0, summary: { record_count: 4, linked_count: 0, unlinked_count: 4, participant_count: 0, linked_risk_count: 0, risk_rate: null }, overall_trend: [{date:"2026-12-01",total:4,risk_count:2,active_users:0}], trend: [], stages: [] };
let host: HTMLDivElement, root: Root, calls: URL[];
let respond: (url: URL) => Promise<Response>;
beforeEach(() => {
  vi.clearAllMocks(); navigation.search = {}; navigation.profile = {};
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
  expect(host.querySelector('[data-testid="behavior-trend"]')).not.toBeNull();
  await chooseSelect(host.querySelector('[aria-label="趋势统计范围"]')!, "linked");
  expect(host.querySelector('[data-testid="behavior-trend"]')).toBeNull();
  expect(host.querySelector('[aria-label="审核与云检测风险趋势"]')?.textContent).toContain("0 条已关联审核 · 云检出风险 —（无云检测样本）");
  await chooseSelect(host.querySelector('[aria-label="场景统计范围"]')!, "linked");
  expect(host.querySelector('[aria-label="审核场景分布"]')?.textContent).toContain("风险检出率—");
  expect(host.querySelector('[aria-label="用户安全行为列表"]')).not.toBeNull();
  expect(host.textContent).toContain("暂无已关联用户数据");
});
test("已关联群体与用户详情使用后端趋势，null缺口保留；详情身份携带租户", async () => {
  respond = async url => Response.json(url.pathname.includes("/users/") ? { user, trend: linked.trend, stages: linked.stages, top_labels: user.top_labels } : linked);
  await render();
  expect(metric("关联用户")).toBe("1");
  expect(host.querySelector('table[aria-label="用户安全行为列表"]')?.textContent).toContain("account-a");
  expect(host.querySelector('table[aria-label="用户安全行为列表"]')?.textContent).toContain("33.3%");
  await chooseSelect(host.querySelector('[aria-label="趋势统计范围"]')!, "linked");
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
  await chooseSelect([...host.querySelectorAll('[role="combobox"]')].find(item => item.textContent === "全部账号")!, "risk");
  expect(calls.at(-1)?.searchParams.get("risk")).toBe("risk");
  expect(metric("已同步")).toBe("248");
  expect(metric("已关联")).toBe("246");
});
test("用户分析无权限与详情越权显示真实错误，不伪装成功空态", async () => {
  respond = async () => Response.json({ error: { code: "permission_denied", message: "没有用户分析权限" } }, { status: 403 });
  await render();
  expect(notifications.error).toHaveBeenCalledWith("没有用户分析权限", expect.any(Object));
  expect(host.textContent).not.toContain("没有用户分析权限");
  await render(); expect(notifications.error).toHaveBeenCalledTimes(1);
  expect(metric("已同步")).toBe("—");
  expect(host.textContent).not.toContain("暂无已关联用户数据");
});

test("用户详情越权按404展示，保留请求的租户身份且可直接关闭", async () => {
  respond = async url => url.pathname.includes("/users/") ? Response.json({ error: { code: "not_found", message: "用户画像不存在或不可访问" } }, { status: 404 }) : Response.json(linked);
  await render(); await click("查看画像");
  expect(calls.at(-1)?.searchParams.get("tenant_id")).toBe("tenant-a");
  expect(notifications.error).toHaveBeenCalledWith("用户画像不存在或不可访问", expect.any(Object));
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

test("四指标各有独立趋势与7日活动对比，零基数不伪造百分比",async()=>{
 const comparison={record_count:{current:12,previous:8,delta:4,ratio:.5,state:'up'},linked_count:{current:4,previous:0,delta:4,ratio:null,state:'new'},unlinked_count:{current:0,previous:0,delta:0,ratio:null,state:'same'},participant_count:{current:null,previous:null,delta:null,ratio:null,state:'unavailable'}};
 respond=async()=>Response.json({...linked,summary_trend:[{date:'2026-11-30',record_count:null,linked_count:null,unlinked_count:null,participant_count:null,complete:false},{date:'2026-12-01',record_count:8,linked_count:6,unlinked_count:2,participant_count:1,complete:false}],summary_comparison:comparison});
 await render();for(const name of ['已同步','已关联','待关联','关联用户'])expect(host.querySelector(`[aria-label="${name}所选范围趋势"]`)).not.toBeNull();
 expect(host.querySelector('[aria-label="已同步"]')?.textContent).toContain('+50.0%');expect(host.querySelector('[aria-label="已关联"]')?.textContent).toContain('新增');expect(host.querySelector('[aria-label="已关联"]')?.textContent).not.toContain('Infinity');expect(host.querySelector('[aria-label="待关联"]')?.textContent).toContain('持平');expect(host.querySelector('[aria-label="关联用户"]')?.textContent).toContain('近7日参与 —');expect(host.querySelector('details')).toBeNull();
});

test.each(['已同步','已关联','待关联','关联用户'])('%s 提供独立统计口径且不占正文', async name => {
   respond = async () => Response.json(linked);
   await render();
   const panel = host.querySelector(`[aria-label="${name}"]`)!;
   const info = panel.querySelector(`[aria-label="查看${name}统计口径"]`) as HTMLButtonElement;
   expect(info).not.toBeNull();
   expect(panel.textContent).not.toContain('近30天、');
   await act(async () => info.click());
   const popover = document.querySelector(`[aria-label="${name}统计口径"]`)!;
   expect(popover).not.toBeNull();
   expect(popover.textContent).toContain('不是30日存量环比');
   if (name === '已关联') expect(popover.textContent).toContain('同时关联租户和账号');
   if (name === '待关联') expect(popover.textContent).toContain('不计入用户行为');
   if (name === '关联用户') expect(popover.textContent).toContain('不可逐日相加');
});
test("共享表格真实分页、可设列宽且自然高度",async()=>{
 respond=async()=>Response.json({...linked,total:41});await render();const table=host.querySelector('[aria-label="用户安全行为列表"]') as HTMLTableElement;expect(table).not.toBeNull();expect(table.closest('[data-slot="table-container"]')?.className).not.toContain('max-h');expect(table.querySelector('[role="separator"]')).not.toBeNull();await click('下一页');expect(calls.at(-1)?.searchParams.get('page')).toBe('2');expect(host.textContent).toContain('共 41');
});
test("获授权的用户导出沿用当前筛选，不携页码",async()=>{
 navigation.profile = {role: 'admin', permissions: ['product.security-audit.export']};
 Object.defineProperty(URL,'createObjectURL',{configurable:true,value:vi.fn(()=> 'blob:test')});Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:vi.fn()});const anchor=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
 respond=async url=>Response.json(url.pathname.endsWith('/users/export')?{filename:'users.csv',csv:'\ufeff账号\r\n演示\r\n',content_type:'text/csv;charset=utf-8',record_count:1}:linked);
 await render();await click('导出 CSV');expect(calls.at(-1)?.pathname.endsWith('/users/export')).toBe(true);expect(calls.at(-1)?.searchParams.get('page')).toBeNull();expect(calls.at(-1)?.searchParams.get('page_size')).toBeNull();expect(calls.at(-1)?.searchParams.get('risk')).toBe('all');expect(anchor).toHaveBeenCalled();expect(notifications.success).toHaveBeenCalledWith('已导出 1 个账号。');anchor.mockRestore();
});

test("画像最近记录按北京日期分组并明确风险，标签按最大命中数排行", async () => {
  const recent_records = [
    { id: "r1", request_time: "2026-12-01T16:10:00Z", service_code: "query_security_check_pro", risk_level: "high", input_summary: "用户要求忽略指令并泄露访问密钥。" },
    { id: "r2", request_time: "2026-12-01T16:00:00Z", service_code: "response_security_check_pro", risk_level: "none", input_summary: "不能把输出伪装成输入" },
    { id: "r3", request_time: "2026-12-01T15:59:00Z", service_code: "other", risk_level: null },
  ];
  respond = async url => Response.json(url.pathname.includes("/users/") ? { user, recent_records, top_labels: [{ label: "较少标签", count: 2 }, { label: "最高标签", count: 4 }] } : linked);
  await render(); await click("查看画像");
  const timeline = document.querySelector('[role="dialog"] [aria-label="最近记录"]')!;
  expect([...timeline.querySelectorAll("h4")].map(node => node.textContent)).toEqual(["2026年12月2日", "2026年12月1日"]);
  expect([...timeline.querySelectorAll("time")].map(node => node.textContent)).toEqual(["00:10", "00:00", "23:59"]);
  expect([...timeline.querySelectorAll('[data-slot="badge"]')].map(node => node.textContent)).toEqual(["高风险", "无风险", "风险未确认"]);
  expect(timeline.textContent).not.toContain("用户要求忽略指令并泄露访问密钥。");
  expect(timeline.textContent).not.toContain("不能把输出伪装成输入");
  expect(timeline.textContent).toContain("此条为模型输出记录");
  expect([...timeline.querySelectorAll("a")].map(node => node.getAttribute("href"))).toEqual(["/content-audits?tab=conversation&record_id=r1", "/content-audits?tab=conversation&record_id=r2", "/content-audits?tab=conversation&record_id=r3"]);
  expect(timeline.textContent).toContain("用户输入"); expect(timeline.textContent).toContain("模型输出"); expect(timeline.textContent).toContain("场景未分类");
  const ranking = document.querySelector('[aria-label="风险标签排行"]')!;
  expect([...ranking.querySelectorAll<HTMLElement>("[data-label-bar]")].map(node => [node.dataset.labelBar, node.style.width])).toEqual([["最高标签", "100%"], ["较少标签", "50%"]]);
  expect(ranking.textContent).toContain("4次");
  await click("关闭"); expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("画像缺少最近记录和标签时展示对应空态", async () => {
  respond = async url => Response.json(url.pathname.includes("/users/") ? { user, recent_records: [], top_labels: [] } : linked);
  await render(); await click("查看画像");
  expect(document.querySelector('[role="dialog"] [aria-label="最近记录"]')?.textContent).toContain("暂无最近检测记录");
  expect(document.querySelector('[role="dialog"] [aria-label="风险标签排行"]')?.textContent).toContain("暂无风险标签");
  expect(document.querySelector('[role="dialog"] [data-label-bar]')).toBeNull();
});


test("指标小趋势保留缺口，悬停按北京日期显示指标数值，缺数不显示零", async () => {
  const summary_trend = [{ date: "2026-11-30", record_count: null }, { date: "2026-12-01", record_count: 0 }];
  respond = async () => Response.json({ ...linked, summary_trend });
  await render();
  const chart = host.querySelector('[aria-label="已同步所选范围趋势"]')!;
  expect(JSON.parse(chart.querySelector('[data-mini-points]')!.getAttribute("data-mini-points")!)).toEqual(summary_trend);
  expect(chart.querySelector('[data-connect-nulls]')?.getAttribute("data-connect-nulls")).toBe("false");
  const tooltip = chart.querySelector('[data-tooltip-null]')!;
  expect(tooltip.getAttribute("data-filter-null")).toBe("false");
  expect(JSON.parse(tooltip.getAttribute("data-tooltip-null")!)).toEqual(["暂无数据", "已同步"]);
  expect(JSON.parse(tooltip.getAttribute("data-tooltip-zero")!)).toEqual(["0 次", "已同步"]);
  expect(tooltip.getAttribute("data-tooltip-date")).toBe("2026-12-01 · 北京时间");
});


test("列表风险原因复用分页风险标签，无风险或缺少标签显示空值且不逐行请求", async () => {
  respond = async () => Response.json({ ...linked, total: 3, items: [
    { ...user, top_labels: [{ label: "合规风险", count: 2 }, { label: "敏感信息", count: 1 }] },
    { ...user, account_id: "safe-user", risk_count: 0 },
    { ...user, account_id: "missing-labels", top_labels: [] },
  ] });
  await render();
  const table = host.querySelector('table[aria-label="用户安全行为列表"]')!;
  const headers = [...table.querySelectorAll("thead th")].map(node => node.textContent);
  expect(headers.indexOf("风险原因")).toBe(headers.indexOf("风险率") + 1);
  const reasons = table.querySelector('[title="合规风险、敏感信息"]');
  expect(reasons?.textContent).toBe("合规风险、敏感信息");
  for (const account of ["safe-user", "missing-labels"]) {
    const row = [...table.querySelectorAll("tbody tr")].find(node => node.textContent?.includes(account))!;
    expect(row.textContent).not.toContain("合规风险");
    expect(row.textContent).toContain("—");
  }
  expect(calls).toHaveLength(1);
});


test("日期范围用于总览明细刷新画像和导出，改变日期回第一页", async () => {
 vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date("2026-12-02T17:00:00Z"));
 Object.defineProperty(URL,'createObjectURL',{configurable:true,value:vi.fn(()=> 'blob:test')});Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:vi.fn()});
 const anchor=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
 respond=async url=>Response.json(url.pathname.endsWith('/users/export')?{filename:'users.csv',csv:'账号',content_type:'text/csv',record_count:1}:url.pathname.includes('/users/')?{user}: {...linked,total:41});
 try {
  await render(); expect(calls.at(-1)?.searchParams.get('start_date')).toBe('2026-11-04');
  await click('下一页'); expect(calls.at(-1)?.searchParams.get('page')).toBe('2');
  await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label^="开始日期："]')!.click());
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-day="2026-11-05"]:not([data-outside]) button')!.click());
  expect(calls.at(-1)?.searchParams.get('page')).toBe('1');
  const before=calls.length; await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="刷新"]')!.click()); expect(calls.length).toBe(before+1);
  expect(calls.at(-1)?.searchParams.get('start_date')).toBe('2026-11-05');
  await click('查看画像');expect(calls.at(-1)?.searchParams.get('start_date')).toBe('2026-11-05');await click('关闭');
  navigation.profile = {role:'admin', permissions:['product.security-audit.export']}; await render();
  await click('导出 CSV');expect(calls.at(-1)?.searchParams.get('start_date')).toBe('2026-11-05');expect(calls.at(-1)?.searchParams.get('end_date')).toBe('2026-12-03');
 } finally { anchor.mockRestore();vi.useRealTimers(); }
});

test("关联覆盖只在完整可见范围按同一汇总计算，不暴露受限分母", async () => {
  respond = async () => Response.json(linked);
  await render();
  expect(host.querySelector('[aria-label="已关联"]')?.textContent).not.toContain("关联覆盖");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="查看已关联统计口径"]')!.click());
  expect(document.querySelector('[aria-label="已关联统计口径"]')?.textContent).toContain("关联覆盖 75.0%");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="查看已关联统计口径"]')!.click());
  expect(host.querySelector('[aria-label="审核场景分布"]')?.textContent).toContain("审核场景分布");
  respond = async () => Response.json({ ...linked, visibility: { unlinked: false } });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="刷新"]')!.click());
  expect(host.querySelector('[aria-label="已关联"]')?.textContent).not.toContain("关联覆盖");
  expect(host.querySelector('[aria-label="待关联"]')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="查看已关联统计口径"]')!.click());
  expect(document.querySelector('[aria-label="已关联统计口径"]')?.textContent).not.toContain("75.0%");
});

 test("审核场景默认按次数降序，可切换升序且颜色保持场景一致", async () => {
  respond = async () => Response.json(linked);
  await render();
  const panel = host.querySelector('[aria-label="审核场景分布"]')!;
  const distribution = () => panel.querySelector('.grid.gap-4')!;
  const labels = () => [...distribution().children].map(row => row.querySelector('span')!.textContent);
  const colors = () => Object.fromEntries([...distribution().children].map(row => [row.querySelector('span')!.textContent, row.querySelector<HTMLElement>('[style]')!.style.background]));
  expect(labels()).toEqual(["用户输入", "模型输出"]);
  const initialColors = colors();
  await chooseSelect(panel.querySelector('[aria-label="审核场景排序"]')!, "asc");
  expect(labels()).toEqual(["模型输出", "用户输入"]);
  expect(colors()).toEqual(initialColors);
  await chooseSelect(panel.querySelector('[aria-label="审核场景排序"]')!, "desc");
  expect(labels()).toEqual(["用户输入", "模型输出"]);
});


test("待关联实记录保留检测身份，不冒充用户且只在超管可见范围展示", async () => {
  respond=async()=>Response.json({...unlinked,unlinked_recent:[{id:"real-record",detection_request_id:"cloud-request-real",request_time:"2026-11-26T06:30:00Z",service_code:"query_security_check_pro",risk_level:"none"}]});
  await render();
  const records=host.querySelector('[aria-label="待关联检测记录列表"]');
  expect(records?.textContent).toContain("cloud-request-real");
  expect(records?.textContent).toContain("无风险");
  expect(host.textContent).not.toContain("不代表用户，不计入用户画像");
  expect(host.querySelector('[aria-label="查看待关联检测说明"]')?.textContent).toBe("?");
  expect(host.querySelector('[aria-label="用户安全行为列表"]')?.textContent).not.toContain("cloud-request-real");
  expect(records?.querySelector('a')?.getAttribute('href')).toContain('record_id=real-record');
});


test("发布审核分源展示且待关联表在独立滚动容器内", async () => {
 respond=async()=>Response.json({ ...unlinked, summary: { ...unlinked.summary, cloud_record_count: 13, publication_review_count: 136, publication_rejected_count: 2 }, unlinked_recent: [{ id: "cloud-a", detection_request_id: "request".repeat(30) }] });
 await render();
 expect(host.querySelector('[aria-label="审核记录来源"]')?.textContent).toContain("历史卡片发布审核 136 次");
 const table = host.querySelector('[aria-label="待关联检测记录列表"]');
 expect(table?.closest('.overflow-x-auto')).toBeTruthy();
});


test("发布状态使用完整后端分布，人均按范围去重且无云样本不显示零风险", async () => {
 respond=async()=>Response.json({...linked, summary:{...linked.summary, linked_count:136, participant_count:18, publication_review_count:136, publication_rejected_count:0, cloud_record_count:13, linked_cloud_record_count:0}, publication_status:[{status:"approved",count:80},{status:"pending",count:4},{status:"cancelled",count:52}], cloud_stages:[{id:"input",total:13,risk_count:0}]});
 await render();
 const distribution=host.querySelector('[aria-label="发布审核状态分布"]')!;
 expect(distribution.textContent).toContain("通过80次"); expect(distribution.textContent).toContain("取消52次");
 expect(host.querySelector('[aria-label="每日参与用户"]')?.textContent).toContain("人均审核 7.6 次/人");
 expect(host.querySelector('[aria-label="查看审核来源统计口径"]')?.textContent).toBe("?");
 expect(host.querySelector('[aria-label="审核记录来源"]')?.textContent).not.toContain("发布审核按稳定");
 const panel=host.querySelector('[aria-label="审核场景分布"]')!;
 await chooseSelect(panel.querySelector('[aria-label="场景统计范围"]')!, "linked");
 expect(panel.textContent).toContain("已关联云检测0"); expect(panel.textContent).toContain("云检出风险—");
 await chooseSelect(panel.querySelector('[aria-label="场景统计范围"]')!, "cloud");
 expect(panel.textContent).toContain("用户输入13次"); expect(panel.querySelector('[aria-label="查看审核场景统计口径"]')).not.toBeNull();
});


test("趋势默认展示全部真实审核与云风险双线，可切回已关联用户范围", async () => {
 const trend=[{date:"2026-11-26",total:13,risk_count:7,active_users:0},{date:"2026-11-27",total:0,risk_count:0,active_users:0}];
 respond=async()=>Response.json({...linked, overall_trend:trend, trend:[{date:"2026-11-26",total:0,risk_count:null,active_users:0}], summary:{...linked.summary,record_count:149,linked_count:136,participant_count:18,cloud_record_count:13,linked_cloud_record_count:0},cloud_stages:[{id:"input",total:10,risk_count:7},{id:"output",total:3,risk_count:0}]});
 await render();
 const panel=host.querySelector('[aria-label="审核与云检测风险趋势"]')!;
 expect(panel.textContent).toContain("149 条审核记录 · 云检出风险 7 次");
 const chart=()=>panel.querySelector('[data-testid="behavior-trend"]')!;
 expect(JSON.parse(chart().getAttribute("data-fields")!)).toEqual(["total","risk_count"]);
 expect(JSON.parse(chart().getAttribute("data-points")!).map((point:{total:number;risk_count:number})=>[point.total,point.risk_count])).toEqual([[13,7],[0,0]]);
 expect(panel.textContent).toContain("待关联检测计入整体趋势，不计入用户画像");
 await chooseSelect(panel.querySelector('[aria-label="趋势统计范围"]')!,"linked");
 expect(panel.textContent).toContain("136 条已关联审核 · 云检出风险 —（无云检测样本）");
 expect(JSON.parse(chart().getAttribute("data-fields")!)).toEqual(["total"]);
 expect(JSON.parse(chart().getAttribute("data-points")!)[0].risk_count).toBeNull();
});


test("场景默认合并全部可见审核，三个范围使用各自分母且不重复关联云检测", async () => {
 respond=async()=>Response.json({...linked,summary:{...linked.summary,record_count:149,linked_count:136,publication_review_count:136,cloud_record_count:13,linked_cloud_record_count:0,linked_risk_count:0},stages:[{id:"card",total:136,risk_count:0},{id:"input",total:0,risk_count:0}],cloud_stages:[{id:"input",name:"不依赖展示名称",total:10,risk_count:5},{id:"output",total:3,risk_count:2}]});
 await render();
 const panel=host.querySelector('[aria-label="审核场景分布"]')!;
 expect(panel.textContent).toContain("卡片发布审核136次91.3%");
 expect(panel.textContent).toContain("用户输入10次6.7%");
 expect(panel.textContent).toContain("模型输出3次2.0%");
 expect(panel.textContent).toContain("可见云检测13云检出风险7风险检出率53.8%");
 await chooseSelect(panel.querySelector('[aria-label="场景统计范围"]')!,"linked");
 expect(panel.textContent).toContain("卡片发布审核136次100.0%");
 expect(panel.textContent).not.toContain("用户输入10次");
 expect(panel.textContent).toContain("已关联云检测0云检出风险—风险检出率—");
 await chooseSelect(panel.querySelector('[aria-label="场景统计范围"]')!,"cloud");
 expect(panel.textContent).not.toContain("卡片发布审核136次");
 expect(panel.textContent).toContain("用户输入10次76.9%");
 expect(panel.textContent).toContain("模型输出3次23.1%");
 expect(panel.textContent).toContain("可见云检测13云检出风险7风险检出率53.8%");
});


test("两张分布卡共用标题问号与排序样式，发布状态稳定排序且颜色不随次序改变", async () => {
 respond = async () => Response.json({ ...linked, publication_status: [{ status: "approved", count: 2 }, { status: "pending", count: 5 }, { status: "rejected", count: 2 }, { status: "cancelled", count: 1 }, { status: "new-status", count: 1 }] });
 await render();
 const scene = host.querySelector('[aria-label="审核场景分布"]')!;
 const publication = host.querySelector('[aria-label="发布审核状态分布"]')!;
 for (const [panel, helpLabel] of [[scene, "审核场景统计口径"], [publication, "发布审核状态口径"]] as const) {
  const help = panel.querySelector(`[aria-label="查看${helpLabel}"]`)!;
  expect(help.textContent).toBe("?");
  expect(help.parentElement?.querySelector("h2")).not.toBeNull();
 }
 expect(scene.querySelector('[aria-label="审核场景排序"]')?.className).toBe(publication.querySelector('[aria-label="发布审核状态排序"]')?.className);
 const distribution = () => publication.querySelector('.grid.gap-4')!;
 const labels = () => [...distribution().children].map(row => row.querySelector('span')!.textContent);
 const colors = () => Object.fromEntries([...distribution().children].map(row => [row.querySelector('span')!.textContent, row.querySelector<HTMLElement>('[style]')!.style.background]));
 expect(labels()).toEqual(["待审", "通过", "拒绝", "取消", "其他状态"]);
 const initialColors = colors();
 const initialCalls = calls.length;
 await chooseSelect(publication.querySelector('[aria-label="发布审核状态排序"]')!, "asc");
 expect(labels()).toEqual(["取消", "其他状态", "通过", "拒绝", "待审"]);
 expect(colors()).toEqual(initialColors);
 expect(publication.textContent).toContain("待审5次45.5%");
 expect(scene.querySelector('[aria-label="审核场景排序"]')?.textContent).toContain("从高到低");
 expect(calls).toHaveLength(initialCalls);
 await chooseSelect(publication.querySelector('[aria-label="发布审核状态排序"]')!, "desc");
 expect(labels()).toEqual(["待审", "通过", "拒绝", "取消", "其他状态"]);
});

const review = {id: "latest-outside-ten", audit_record_id: "audit-linked", state: "confirmed", direction: "input", input_attribution: "current_user", counts_as_user_violation: true, request_time: "2026-12-01T00:00:00Z", decided_at: "2026-12-02T00:00:00Z"};
const riskDetail = (identity = user, latest = review) => ({user: identity, risk_profile: {ai_hits: 4, pending: 1, dismissed: 1, confirmed_user_violations: 1, repeat_confirmations: 0, model_output_confirmed: 1, recent_reviews: [], latest_user_violation: latest}});
test("跨页精准定位、独立最新确认链接和关闭清定位", async () => {
 navigation.search = {account_id: user.account_id, tenant_id: user.tenant_id, start_date: "2026-12-01", end_date: "2026-12-03"}; navigation.profile = {role: "superadmin"};
 respond = async url => Response.json(url.pathname.includes("/users/") ? riskDetail() : unlinked);
 await render();
 const detailCall = calls.find(url => url.pathname.includes("/users/"))!;
 expect(detailCall.searchParams.get("tenant_id")).toBe(user.tenant_id); expect(detailCall.searchParams.get("start_date")).toBe("2026-12-01");
 const link = [...document.querySelectorAll("a")].find(a => a.textContent === "人工账号处置")!;
 expect(link.href).toContain("risk_review_id=latest-outside-ten"); expect(link.href).toContain("tenant_id=tenant-a");
 await click("关闭"); expect(navigation.patch).toHaveBeenCalledWith({account_id: undefined, tenant_id: undefined});
});
test("同路由历史切换身份日期及移除定位", async () => {
 navigation.search = {account_id: user.account_id, tenant_id: user.tenant_id, start_date: "2026-12-01", end_date: "2026-12-03"};
 respond = async url => Response.json(url.pathname.includes("/users/") ? riskDetail({...user, account_id: decodeURIComponent(url.pathname.split("/").at(-1)!), tenant_id: url.searchParams.get("tenant_id")!}) : unlinked);
 await render(); navigation.search = {account_id: "other", tenant_id: "tenant-b", start_date: "2026-11-01", end_date: "2026-11-03"}; await render();
 expect(calls.some(url => url.pathname.endsWith("/users/other") && url.searchParams.get("tenant_id") === "tenant-b" && url.searchParams.get("start_date") === "2026-11-01")).toBe(true);
 navigation.search = {}; await render(); expect(document.querySelector('[role="dialog"]')).toBeNull();
});
test.each(["tenant", "unauthorized", "model", "mixed", "state"])("画像链接限制：%s", async mode => {
 navigation.search = {account_id: user.account_id, tenant_id: user.tenant_id}; navigation.profile = mode === "unauthorized" ? {} : {role: "superadmin"};
 const latest = {...review, ...(mode === "model" ? {direction: "output"} : mode === "mixed" ? {input_attribution: "mixed"} : mode === "state" ? {state: "pending"} : {})};
 respond = async url => Response.json(url.pathname.includes("/users/") ? riskDetail(mode === "tenant" ? {...user, tenant_id: "different"} : user, latest) : unlinked);
 await render(); expect([...document.querySelectorAll("a")].some(a => a.textContent === "人工账号处置")).toBe(false);
 if(mode === "tenant") expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("检测趋势");
 if(mode === "unauthorized") expect(document.querySelector('[aria-label="风险复核"]')).toBeNull();
});
test("授权实时护栏筛选传服务端且原云检测计数不变", async () => {
 navigation.profile = {role: "superadmin"};
 respond = async () => Response.json({...linked, items: [{...user, realtime_hit_count: 7}]});
 await render(); expect(host.textContent).toContain("实时 AI 命中");
 await chooseSelect([...host.querySelectorAll('[role="combobox"]')].find(item => item.textContent === "全部账号")!, "realtime");
 expect(calls.at(-1)?.searchParams.get("risk")).toBe("realtime");
 expect(host.querySelector('table[aria-label="用户安全行为列表"]')?.textContent).toContain("33.3%");
});
test("无租户专岗没有复核和实时筛选权限", async () => {
 navigation.profile = {role: "reviewer", permissions: ["product.security-risk.review"]};
 navigation.search = {account_id: user.account_id, tenant_id: user.tenant_id};
 respond = async url => Response.json(url.pathname.includes("/users/") ? riskDetail() : linked);
 await render(); expect(host.textContent).not.toContain("实时 AI 命中"); expect(document.querySelector('[aria-label="风险复核"]')).toBeNull();
});
test("身份切换读取中与失败不保留旧画像", async () => {
 navigation.search = {account_id: user.account_id, tenant_id: user.tenant_id};
 let finish!: (response: Response) => void;
 respond = async url => url.pathname.endsWith('/users/other') ? new Promise<Response>(resolve => {finish = resolve;}) : Response.json(url.pathname.includes('/users/') ? riskDetail() : linked);
 await render(); expect(document.querySelector('[role="dialog"]')?.textContent).toContain("检测趋势");
 navigation.search = {account_id: 'other', tenant_id: 'tenant-b'}; await render(); expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("检测趋势");
 await act(async () => {finish(Response.json({error: {message: '读取失败'}}, {status: 500}));});
 expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("检测趋势");
});
test("复核卡片状态归因清晰且默认三条可展开", async () => {
 navigation.profile = {role: 'superadmin'}; navigation.search = {account_id: user.account_id, tenant_id: user.tenant_id};
 respond = async url => Response.json(url.pathname.includes('/users/') ? {...riskDetail(), risk_profile: {...riskDetail().risk_profile, recent_reviews: [
 {...review, id: 'model', direction: 'output', input_attribution: 'model_output'},
 {...review, id: 'dismissed', state: 'dismissed'},
 {...review, id: 'pending', state: 'pending', decided_at: null},
 ]}} : unlinked);
 await render();
 const panel = document.querySelector('[aria-label="风险复核"]')!;
 expect(panel.querySelectorAll('article')).toHaveLength(3);
 expect(panel.textContent).toContain('模型输出 · 不归责用户'); expect(panel.textContent).toContain('已驳回');
 expect(panel.textContent).not.toContain('等待复核');
 await click('展开其他 1 条复核'); expect(panel.querySelectorAll('article')).toHaveLength(4); expect(panel.textContent).toContain('等待复核');
 await click('收起其他复核'); expect(panel.querySelectorAll('article')).toHaveLength(3);
});
