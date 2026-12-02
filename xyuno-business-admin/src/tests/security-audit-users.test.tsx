// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditUsersPage } from "@/live/security-audit-users";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "safety-test", target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children, search, params, ...props }: { children: React.ReactNode; search?: Record<string, string>; params?: Record<string, string> }) => <a {...props} href={"/" + params?.module + "?" + new URLSearchParams(search)}>{children}</a> }));
vi.mock("@/live/domains/analytics/dashboard-trend", () => ({ DashboardTrend: ({ items }: { items: unknown[] }) => <div data-testid="behavior-trend" data-points={JSON.stringify(items)} /> }));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  LineChart: ({ data, children }: { data: unknown[]; children: React.ReactNode }) => <div data-mini-points={JSON.stringify(data)}>{children}</div>,
  Line: ({ connectNulls }: { connectNulls: boolean }) => <span data-connect-nulls={String(connectNulls)} />,
  CartesianGrid: () => null, XAxis: () => null,
  Tooltip: ({ filterNull, formatter, labelFormatter }: { filterNull: boolean; formatter: (value: unknown) => string[]; labelFormatter: (date: string) => string }) => <span data-tooltip-null={JSON.stringify(formatter(null))} data-tooltip-zero={JSON.stringify(formatter(0))} data-filter-null={String(filterNull)} data-tooltip-date={labelFormatter("2026-12-01")} />,
}));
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
  expect(host.querySelector('[aria-label="用户安全行为列表"]')).not.toBeNull();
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

test("四指标各有独立趋势与7日活动对比，零基数不伪造百分比",async()=>{
 const comparison={record_count:{current:12,previous:8,delta:4,ratio:.5,state:'up'},linked_count:{current:4,previous:0,delta:4,ratio:null,state:'new'},unlinked_count:{current:0,previous:0,delta:0,ratio:null,state:'same'},participant_count:{current:null,previous:null,delta:null,ratio:null,state:'unavailable'}};
 respond=async()=>Response.json({...linked,summary_trend:[{date:'2026-11-30',record_count:null,linked_count:null,unlinked_count:null,participant_count:null,complete:false},{date:'2026-12-01',record_count:8,linked_count:6,unlinked_count:2,participant_count:1,complete:false}],summary_comparison:comparison});
 await render();for(const name of ['已同步','已关联','待关联','关联用户'])expect(host.querySelector(`[aria-label="${name}近30天趋势"]`)).not.toBeNull();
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
test("用户导出当前筛选不携页码，下载服务端CSV",async()=>{
 Object.defineProperty(URL,'createObjectURL',{configurable:true,value:vi.fn(()=> 'blob:test')});Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:vi.fn()});const anchor=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
 respond=async url=>Response.json(url.pathname.endsWith('/users/export')?{filename:'users.csv',csv:'\ufeff账号\r\n演示\r\n',content_type:'text/csv;charset=utf-8',record_count:1}:linked);
 await render();await click('导出 CSV');expect(calls.at(-1)?.pathname.endsWith('/users/export')).toBe(true);expect(calls.at(-1)?.searchParams.get('page')).toBeNull();expect(calls.at(-1)?.searchParams.get('page_size')).toBeNull();expect(calls.at(-1)?.searchParams.get('risk')).toBe('all');expect(anchor).toHaveBeenCalled();expect(host.textContent).toContain('已导出 1 个账号');anchor.mockRestore();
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
  expect(timeline.textContent).toContain("用户要求忽略指令并泄露访问密钥。");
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
  const chart = host.querySelector('[aria-label="已同步近30天趋势"]')!;
  expect(JSON.parse(chart.querySelector('[data-mini-points]')!.getAttribute("data-mini-points")!)).toEqual(summary_trend);
  expect(chart.querySelector('[data-connect-nulls]')?.getAttribute("data-connect-nulls")).toBe("false");
  const tooltip = chart.querySelector('[data-tooltip-null]')!;
  expect(tooltip.getAttribute("data-filter-null")).toBe("false");
  expect(JSON.parse(tooltip.getAttribute("data-tooltip-null")!)).toEqual(["暂无数据", "已同步"]);
  expect(JSON.parse(tooltip.getAttribute("data-tooltip-zero")!)).toEqual(["0 次", "已同步"]);
  expect(tooltip.getAttribute("data-tooltip-date")).toBe("2026-12-01 · 北京时间");
});

test("关联覆盖只在完整可见范围按同一汇总计算，不暴露受限分母", async () => {
  respond = async () => Response.json(linked);
  await render();
  expect(host.querySelector('[aria-label="已关联"]')?.textContent).toContain("关联覆盖 75.0%");
  expect(host.querySelector('[aria-label="审核场景分布"]')?.textContent).toContain("已关联审核场景");
  respond = async () => Response.json({ ...linked, visibility: { unlinked: false } });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="刷新"]')!.click());
  expect(host.querySelector('[aria-label="已关联"]')?.textContent).not.toContain("关联覆盖");
  expect(host.querySelector('[aria-label="待关联"]')).toBeNull();
});
