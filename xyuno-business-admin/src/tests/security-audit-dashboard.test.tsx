// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { AuditOverview, AuditSparkline } from "@/live/security-audit-dashboard";
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AreaChart: ({ data, children }: { data: unknown[]; children: React.ReactNode }) => <svg data-testid="sparkline" data-points={JSON.stringify(data)}>{children}</svg>,
  Area: ({ connectNulls, dataKey }: { connectNulls: boolean; dataKey: string }) => <g data-series={dataKey} data-connect-nulls={String(connectNulls)} />,
  CartesianGrid: () => null, XAxis: () => null, Tooltip: () => null,
}));
const fixture = {
  total: 10, risk_count: 2, linked_count: 4, unlinked_count: 6,
  association: { card_context_count: 3, conversation_count: 4 },
  stages: [{ id: "input", total: 7 }, { id: "output", total: 2 }, { id: "unknown", total: 1 }],
  dimensions: [{ id: "contentModeration", name: "内容合规", total: 8, risk_count: 2 }, { id: "modelHallucination", name: "模型幻觉", total: null, risk_count: null }],
  top_labels: [{ label: "敏感信息", count: 2 }, { label: "提示词注入", count: 1 }],
  trend: [{ date: "2026-11-30", total: null, risk_count: null, observed: false, complete: false }, { date: "2026-12-01", total: 10, risk_count: 2, observed: true, complete: false }],
};
function render(data = fixture) {
  const host = document.createElement("div"); host.innerHTML = renderToStaticMarkup(<AuditOverview data={data} />); return host;
}
test("fixture：图形流向包含卡片未接入场景和已证实输入输出及5维度，计数及关联语义真实", () => {
  const host = render();
  expect(host.querySelectorAll(".audit-source-node")).toHaveLength(3);
  expect(host.querySelectorAll(".audit-dimension-row")).toHaveLength(5);
  expect(host.querySelectorAll(".audit-flow-pulse")).toHaveLength(9);
  expect(host.querySelector(".audit-flow-scenario-unavailable .audit-flow-pulse")).toBeNull();
  expect(host.querySelector(".audit-flow-hub")?.textContent).toContain("安全审计");
  expect([...host.querySelectorAll(".audit-source-node > div")].map(node => node.textContent)).toEqual(["卡片内容未接入", "用户输入7 次", "模型输出2 次"]);
  expect(host.querySelector(".audit-dimension-row")?.textContent).toContain("内容合规82");
  expect(host.querySelectorAll(".audit-dimension-row")[4].textContent).toContain("模型幻觉——");
  expect(host.textContent).toContain("检出率 20.0%");
  expect(host.textContent).toContain("业务关联率 40.0%");
  expect(host.textContent).toContain("连线表示结果归集关系，不代表实时拦截已启用");
  expect(host.textContent).toContain("卡片上下文关联不代表卡片图文已审核");
});
test("fixture：双指标微趋势使用原始日期和null，不跨未同步日期连线", () => {
  const host = render();
  const charts = host.querySelectorAll('[data-testid="sparkline"]');
  expect(charts).toHaveLength(2);
  for (const chart of charts) expect(JSON.parse(chart.getAttribute("data-points")!)).toEqual(fixture.trend);
  expect(host.querySelector('[data-series="total"]')?.getAttribute("data-connect-nulls")).toBe("false");
  expect(host.querySelector('[data-series="risk_count"]')?.getAttribute("data-connect-nulls")).toBe("false");
  expect(host.textContent).toContain("未同步日期留空，未完整同步的日期仅展示已获取的数据");
});
test("fixture：TOP5横条按最大命中数相对长度，缺失容量保留—", () => {
  const host = render();
  expect([...host.querySelectorAll<HTMLElement>(".audit-ranking-track > div")].map(bar => bar.style.width)).toEqual(["100%", "50%"]);
  expect(host.textContent).toContain("敏感信息2 次");
  expect(host.textContent).toContain("提示词注入1 次");
  expect(host.textContent).toContain("横条按命中次数对比");
  expect(host.textContent).toContain("当前 QPS—QPS 容量—");
});
test("fixture：未同步日期不画全零趋势，零分母不显示0%安全结论", () => {
  const host = render({ ...fixture, total: 0, risk_count: 0, linked_count: 0, unlinked_count: 0, top_labels: [], trend: [fixture.trend[0]] });
  expect(host.querySelector('[data-testid="sparkline"]')).toBeNull();
  expect(host.querySelectorAll(".audit-spark-empty")).toHaveLength(2);
  expect(host.textContent).toContain("检出率 —");
  expect(host.textContent).toContain("业务关联率 —");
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

test("统计口径默认折叠，主界面不堆叠说明行且关键只读/未接入状态可见", () => {
  const host = render();
  expect(host.querySelectorAll(".audit-note")).toHaveLength(0);
  const details = host.querySelector("details")!;
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toBe("统计口径");
  expect(details.textContent).toContain("不代表实时拦截已启用");
  expect(host.querySelector('[aria-label="安全审计覆盖"]')?.textContent).toContain("只读审计");
  expect(host.querySelector('[aria-label="服务容量"]')?.textContent).toContain("未接入");
});

test("水平零高度路径使用用户空间渐变，所有段保留独立纯色底线而非仅动画亮点", () => {
  const host = render();
  const gradient = host.querySelector(".audit-flow-lines linearGradient")!;
  expect(gradient.getAttribute("gradientUnits")).toBe("userSpaceOnUse");
  expect(gradient.getAttribute("x2")).toBe("900");
  expect(host.querySelectorAll(".audit-flow-base")).toHaveLength(11);
  for (const d of ["M 130 220 C 160 220, 155 220, 190 220", "M 290 220 C 340 220, 340 220, 390 220"]) {
    const path = [...host.querySelectorAll(".audit-flow-base")].find(path => path.getAttribute("d") === d)!;
    expect(path).toBeTruthy(); expect(path.getAttribute("stroke")).toBe("var(--primary)");
    expect(path.getAttribute("class")).not.toContain("pulse");
  }
});
