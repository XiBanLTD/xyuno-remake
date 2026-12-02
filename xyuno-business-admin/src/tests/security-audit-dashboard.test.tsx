// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Row } from "@/live/infra/api";
import { AuditOverview, AuditSparkline } from "@/live/security-audit-dashboard";
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AreaChart: ({ data, children }: { data: unknown[]; children: React.ReactNode }) => <svg data-testid="sparkline" data-points={JSON.stringify(data)}>{children}</svg>,
  ComposedChart: ({ data, children }: { data: unknown[]; children: React.ReactNode }) => <svg data-testid="sync-trend" data-points={JSON.stringify(data)}>{children}</svg>,
  BarChart: ({ data, children }: { data: unknown[]; children: React.ReactNode }) => <svg data-testid="local-trend" data-points={JSON.stringify(data)}>{children}</svg>,
  Bar: () => null, Line: () => null,
  Area: ({ connectNulls, dataKey }: { connectNulls: boolean; dataKey: string }) => <g data-series={dataKey} data-connect-nulls={String(connectNulls)} />,
  CartesianGrid: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null,
}));
const fixture = {
  total: 10, risk_count: 2, linked_count: 4, unlinked_count: 6,
  association: { card_context_count: 3, conversation_count: 4 },
  stages: [{ id: "input", total: 7 }, { id: "output", total: 2 }, { id: "unknown", total: 1 }],
  dimensions: [{ id: "contentModeration", name: "内容合规", total: 8, risk_count: 2 }, { id: "modelHallucination", name: "模型幻觉", total: null, risk_count: null }],
  top_labels: [{ label: "敏感信息", count: 2 }, { label: "提示词注入", count: 1 }],
  trend: [{ date: "2026-11-30", total: null, risk_count: null, observed: false, complete: false }, { date: "2026-12-01", total: 10, risk_count: 2, observed: true, complete: false }],
};
function render(data: Row = fixture) {
  const host = document.createElement("div"); host.innerHTML = renderToStaticMarkup(<AuditOverview data={data} />); return host;
}
test("fixture：图形流向包含卡片未接入场景和已证实输入输出及5维度，计数及关联语义真实", () => {
  const host = render();
  expect(host.querySelectorAll(".audit-source-node")).toHaveLength(3);
  expect(host.querySelectorAll(".audit-dimension-row")).toHaveLength(5);
  expect(host.querySelectorAll(".audit-flow-pulse")).toHaveLength(9);
  expect(host.querySelector(".audit-flow-scenario-unavailable .audit-flow-pulse")).toBeNull();
  expect(host.querySelector(".audit-flow-hub")?.textContent).toContain("安全审计");
  expect([...host.querySelectorAll(".audit-source-node > div")].map(node => node.textContent)).toEqual(["卡片发布审核未接入", "用户输入7 次", "模型输出2 次"]);
  expect(host.querySelector(".audit-dimension-row")?.textContent).toContain("内容合规82");
  expect(host.querySelectorAll(".audit-dimension-row")[4].textContent).toContain("模型幻觉——");
  expect(host.textContent).toContain("检出率 20.0%");
});
test("fixture：双指标微趋势使用原始日期和null，不跨未同步日期连线", () => {
  const host = render();
  const charts = host.querySelectorAll('[data-testid="sparkline"]');
  expect(charts).toHaveLength(2);
  for (const chart of charts) expect(JSON.parse(chart.getAttribute("data-points")!)).toEqual(fixture.trend);
  expect(host.querySelector('[data-series="total"]')?.getAttribute("data-connect-nulls")).toBe("false");
  expect(host.querySelector('[data-series="risk_count"]')?.getAttribute("data-connect-nulls")).toBe("false");
});
test("fixture：TOP5横条按最大命中数相对长度，缺失容量保留—", () => {
  const host = render();
  expect([...host.querySelectorAll<HTMLElement>(".audit-ranking-track > div")].map(bar => bar.style.width)).toEqual(["100%", "50%"]);
  expect(host.textContent).toContain("敏感信息2 次");
  expect(host.textContent).toContain("提示词注入1 次");
  expect(host.textContent).toContain("当前 QPS—QPS 容量—");
});
test("fixture：未同步日期不画全零趋势，零分母不显示0%安全结论", () => {
  const host = render({ ...fixture, total: 0, risk_count: 0, linked_count: 0, unlinked_count: 0, top_labels: [], trend: [fixture.trend[0]] });
  expect(host.querySelector('[data-testid="sparkline"]')).toBeNull();
  expect(host.querySelectorAll(".audit-spark-empty")).toHaveLength(2);
  expect(host.textContent).toContain("检出率 —");
  expect(host.textContent).not.toContain("0.0%");
  expect(host.querySelectorAll(".audit-ranking-track > div")).toHaveLength(0);
});
test("fixture：真实已同步零值允许绘图；长标签保留完整内容", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<AuditSparkline items={[{ date: "2026-12-01", total: 0, observed: true, complete: true }]} field="total" label="检测请求" color="var(--primary)" />);
  expect(host.querySelector('[data-testid="sparkline"]')).not.toBeNull();
  const label = "风险标签".repeat(30);
  const result = render({ ...fixture, top_labels: [{ label, count: 1 }] });
  expect(result.querySelector(".audit-ranking-label")?.textContent).toContain(label);
});

test("统计口径通过圆形按钮展开，Esc 关闭并返回焦点，主界面保留必要状态", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AuditOverview data={fixture} />));
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="查看统计口径"]')!;
    expect(trigger).toBeTruthy();
    expect(trigger.textContent).toBe("!");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[role="dialog"][aria-label="统计口径"]')).toBeNull();
    expect(host.querySelectorAll(".audit-note, details")).toHaveLength(0);
    expect(host.querySelector('[aria-label="安全审计覆盖"]')?.textContent).not.toContain("只读审计");
    expect(host.querySelector('[aria-label="服务容量"]')?.textContent).toContain("未接入");
    trigger.focus();
    await act(async () => trigger.click());
    const popover = document.querySelector('[role="dialog"][aria-label="统计口径"]')!;
    expect(popover.textContent).toContain("不代表实时拦截已启用");
    expect(popover.textContent).toContain("未同步日期留空，未完整同步的日期仅展示已获取的数据");
    expect(popover.textContent).toContain("卡片上下文关联不代表卡片图文已审核");
    expect(popover.textContent).toContain("横条按命中次数对比");
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="dialog"][aria-label="统计口径"]')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});

test("水平零高度路径使用用户空间渐变，所有段保留独立纯色底线而非仅动画亮点", () => {
  const host = render();
  const gradient = host.querySelector(".audit-flow-lines linearGradient")!;
  expect(gradient.getAttribute("gradientUnits")).toBe("userSpaceOnUse");
  expect(gradient.getAttribute("x2")).toBe("900");
  expect(host.querySelectorAll(".audit-flow-base")).toHaveLength(11);
  for (const d of ["M 130 270 C 160 270, 155 220, 190 220", "M 290 220 C 340 220, 340 220, 390 220"]) {
    const path = [...host.querySelectorAll(".audit-flow-base")].find(path => path.getAttribute("d") === d)!;
    expect(path).toBeTruthy(); expect(path.getAttribute("stroke")).toBe("var(--primary)");
    expect(path.getAttribute("class")).not.toContain("pulse");
  }
});

test("容量仅展示监测数据，真实缺数留明确空态；演示双趋势保留缺测日期", () => {
  const missing = render();
  expect(missing.querySelector(".audit-capacity-empty")?.textContent).toContain("暂无 QPS 监测数据");
  expect(missing.querySelector('[aria-label="业务关联"]')).toBeNull();
  const qps_trend = [{ date: "2026-12-01", qps: null, qps_limit: null, observed: false }, { date: "2026-12-02", qps: 12, qps_limit: 100, observed: true }];
  const host = render({ ...fixture, is_demo: true, capacity: { current_qps: 12, qps_limit: 100 }, qps_trend, period: { start_at: "2026-11-30T16:00:00.000Z", end_at: "2026-12-02T16:00:00.000Z", days: 2 } });
  expect(host.querySelector(".audit-capacity")?.textContent).toBe("当前 QPS12QPS 容量100");
  expect(JSON.parse(host.querySelector('.audit-capacity-trend [data-testid="sparkline"]')!.getAttribute("data-points")!)).toEqual(qps_trend);
  for (const series of ["qps", "qps_limit"]) expect(host.querySelector(`[data-series="${series}"]`)?.getAttribute("data-connect-nulls")).toBe("false");
  expect(host.querySelector(".audit-sparkline")?.getAttribute("aria-label")).toContain("12/1 — 12/2");
  expect(host.innerHTML).not.toContain("近30天");
});

test.each([
  [{ status: "running", enabled: false }, {}, "同步中"],
  [{ status: "failed", enabled: true }, {}, "同步失败"],
  [{ status: "idle", enabled: false }, {}, "同步暂停"],
  [{ status: "idle", enabled: true }, { scheduler_enabled: false }, "等待调度"],
  [{ status: "idle", enabled: true }, { credential_configured: false }, "待接入"],
  [{ status: "idle", enabled: true }, { scheduler_enabled: true }, "等待同步"],
  [{ status: "idle", enabled: true, last_success_at: "2026-12-01T00:00:00Z" }, { scheduler_enabled: true }, "同步正常"],
  [{ status: "idle", enabled: true, last_success_at: "2026-12-01T00:00:00Z", window_start: "2026-12-01T00:00:00Z" }, { scheduler_enabled: true }, "历史追赶中"],
  [{ status: "idle", enabled: true, last_success_at: "2026-12-01T00:00:00Z", last_error: "scan_sync_failed" }, { scheduler_enabled: true }, "同步失败"],
])("同步状态由调度和凭据事实产生标签", (state, health, expected) => {
  const host = render({ ...fixture, state, health });
  expect(host.querySelector('[aria-label="日志同步状态"] [data-slot="badge"]')?.textContent).toBe(expected);
});


test("总览同步卡复用每小时归集趋势，缺少真实趋势时显示空态", () => {
  const empty = render();
  expect(empty.querySelector('[aria-label="日志同步状态"]')?.textContent).toContain("暂无同步量趋势数据");
  const sync_trend = [{ bucket_start: "2026-12-02T00:00:00Z", synced_count: 12 }];
  const host = render({ ...fixture, sync_trend });
  const panel = host.querySelector('[aria-label="日志同步状态"]')!;
  expect(JSON.parse(panel.querySelector('[data-testid="sync-trend"]')!.getAttribute("data-points")!)).toEqual([{ timestamp: Date.parse(sync_trend[0].bucket_start), synced_count: 12 }]);
  expect(panel.textContent).toContain("管理接入与同步");
  expect(panel.textContent).not.toContain("暂无同步量趋势数据");
});

test("场景连线按已同步记录活动，真实卡片计数可用且零值不产生流动", () => {
  for (const count of [10, 0, null]) {
    const host = render({ ...fixture, stages: [{ id: "card", total: count }, { id: "input", total: 0 }, { id: "output", total: 292 }] });
    expect(host.querySelectorAll('[data-scenario="card"] .audit-flow-pulse')).toHaveLength(count === 10 ? 2 : 0);
    expect(host.querySelectorAll('[data-scenario="input"] .audit-flow-pulse')).toHaveLength(0);
    expect(host.querySelectorAll('[data-scenario="output"] .audit-flow-pulse')).toHaveLength(2);
    expect(host.querySelector('.audit-source-node-0')?.textContent).toBe(count == null ? "卡片发布审核未接入" : `卡片发布审核${count} 次`);
  }
});

test("筛选集中于看板右上角，场景选择与维度重置联动，暂停和减少动态效果保留", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const scrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const onScenarioChange = vi.fn();
  const onDimensionChange = vi.fn();
  try {
    await act(async () => root.render(<AuditOverview data={fixture} onScenarioChange={onScenarioChange} />));
    expect(host.querySelector('.audit-flow-sources button')).toBeNull();
    expect(host.querySelector('.audit-flow-dimensions button')).toBeNull();
    expect(host.querySelector('.audit-scenario-footer')).toBeNull();
    expect(host.querySelectorAll('.audit-dashboard-filters [role="combobox"]')).toHaveLength(2);
    expect(host.querySelector('.audit-provider-local')?.textContent).toContain('业务审核');
    expect(host.textContent).not.toContain('本地历史');
    await act(async () => root.render(<AuditOverview data={fixture} dimension="contentModeration" onDimensionChange={onDimensionChange} onScenarioChange={onScenarioChange} />));
    const scenarioTrigger = host.querySelector<HTMLButtonElement>('.audit-dashboard-filters [aria-label="审核场景"]')!;
    await act(async () => { scenarioTrigger.focus(); scenarioTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    const cardOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === '卡片发布审核')!;
    expect(cardOption).toBeTruthy();
    await act(async () => cardOption.click());
    expect(onScenarioChange).toHaveBeenCalledWith('card');
    expect(onDimensionChange).toHaveBeenCalledWith('all');
    await act(async () => root.render(<AuditOverview data={{ ...fixture, risk_count: 0 }} scenario="card" onScenarioChange={onScenarioChange} />));
    expect(host.querySelector<HTMLButtonElement>('.audit-dashboard-filters [aria-label="检测分类"]')?.disabled).toBe(true);
    expect(host.querySelector('[aria-label="发布审核申请"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="检出风险"]')?.textContent).toContain('检出风险—');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="暂停动效"]')!.click());
    expect(host.querySelector('.audit-overview')?.getAttribute('data-motion')).toBe('off');
    await act(async () => root.unmount());
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const reducedRoot = createRoot(host);
    try {
      await act(async () => reducedRoot.render(<AuditOverview data={fixture} />));
      expect(host.querySelector('.audit-overview')?.getAttribute('data-motion')).toBe('off');
      expect(host.querySelector<HTMLButtonElement>('button[aria-label="系统已减少动态效果"]')?.disabled).toBe(true);
    } finally { await act(async () => reducedRoot.unmount()); }
  } finally {
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    host.remove(); vi.unstubAllGlobals();
  }
});

test("本地概况使用所选日期来源统计，记录时间分布不伪装同步量或QPS", () => {
  const daily = [{ date: "2026-12-01", historical_count: 2, synthetic_count: 4, other_count: 0 }];
  const host = render({ ...fixture, data_source: { kind: "local_rehearsal" }, dataset: { total: 6, historical_count: 2, synthetic_count: 4, other_count: 0, daily, observed_start: "2026-12-01T00:00:00+08:00", observed_end: "2026-12-01T23:59:59+08:00" }, period: { start_at: "2026-11-30T16:00:00Z", end_at: "2026-12-01T16:00:00Z" }, state: { last_success_at: "2020-01-01T00:00:00Z" } });
  const sources = host.querySelector('[aria-label="本地记录概况"]')!;
  expect(sources.textContent).toContain("所选时段记录（条）6");
  expect(sources.textContent).toContain("峰值日记录（条 / 日）6");
  expect(sources.textContent).toContain("历史记录2 条33.3%");
  expect(sources.textContent).toContain("脱敏模拟4 条66.7%");
  const collected = host.querySelector('[aria-label="本地记录归集状态"]')!;
  expect(collected.textContent).toContain("12/1 — 12/1");
  expect(collected.textContent).toContain("最早记录时间");
  expect(collected.textContent).toContain("不表示云端同步量或实际导入时刻");
  expect(JSON.parse(collected.querySelector('[data-testid="local-trend"]')!.getAttribute('data-points')!)).toEqual(daily);
  expect(host.querySelector('[aria-label="服务容量"]')).toBeNull();
  expect(host.querySelector('[aria-label="每小时同步量"]')).toBeNull();
  expect(collected.textContent).not.toContain("2020");
});
