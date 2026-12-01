// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { AuditOverview } from "@/live/security-audit-dashboard";
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@/live/domains/analytics/dashboard-trend", () => ({ DashboardTrend: ({ items }: { items: unknown[] }) => <div data-testid="trend" data-points={JSON.stringify(items)} /> }));
const fixture = {
  total: 10, risk_count: 2, linked_count: 4, unlinked_count: 6,
  association: { card_context_count: 3, conversation_count: 4 },
  stages: [{ id: "input", total: 7 }, { id: "output", total: 2 }, { id: "unknown", total: 1 }],
  dimensions: [{ name: "内容合规", total: 8, risk_count: 2 }, { name: "模型幻觉", total: null, risk_count: null }],
  top_labels: [{ label: "敏感信息", count: 2 }, { label: "提示词注入", count: 1 }],
  trend: [{ date: "2026-11-30", total: null, risk_count: null, observed: false, complete: false }, { date: "2026-12-01", total: 10, risk_count: 2, observed: true, complete: false }],
};
function render(data = fixture) {
  const host = document.createElement("div"); host.innerHTML = renderToStaticMarkup(<AuditOverview data={data} />); return host;
}
test("fixture：三段覆盖结构展示请求环节、维度真实计数和风险TOP5，缺失容量不显示0", () => {
  const host = render();
  expect(host.textContent).toContain("01　接入来源与关联");
  expect(host.textContent).toContain("02　审核环节");
  expect(host.textContent).toContain("03　防护维度");
  expect(host.textContent).toContain("风险检出率20.0%");
  expect(host.textContent).toContain("业务关联率40.0%");
  expect(host.textContent).toContain("用户输入7模型输出2环节未确认1");
  expect(host.textContent).toContain("内容合规82");
  expect(host.textContent).toContain("模型幻觉——");
  expect(host.textContent).toContain("敏感信息2 次");
  expect(host.textContent).toContain("提示词注入1 次");
  expect(host.textContent).toContain("当前 QPS—QPS 容量—");
});
test("fixture：未同步日期维持null间断，部分数据保留真实值并说明", () => {
  const host = render();
  const points = JSON.parse(host.querySelector('[data-testid="trend"]')!.getAttribute("data-points")!);
  expect(points).toEqual(fixture.trend.map(item => ({ ...item, day: item.date })));
  expect(points[0].total).toBeNull();
  expect(host.textContent).toContain("未同步日期留空，未完整同步的日期仅展示已获取的数据");
});
test("fixture：没有已同步日期不画全零趋势，零分母不显示0%安全结论", () => {
  const host = render({ ...fixture, total: 0, risk_count: 0, linked_count: 0, unlinked_count: 0, trend: [fixture.trend[0]] });
  expect(host.querySelector('[data-testid="trend"]')).toBeNull();
  expect(host.textContent).toContain("风险检出率—");
  expect(host.textContent).toContain("业务关联率—");
  expect(host.textContent).not.toContain("0.0%");
});
