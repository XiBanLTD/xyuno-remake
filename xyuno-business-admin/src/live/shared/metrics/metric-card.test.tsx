import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MetricCard } from "./metric-card";

describe("MetricCard", () => {
  it("preserves zero and renders missing readings without navigation", () => {
    expect(renderToStaticMarkup(<dl><MetricCard label="数量" value={0} /></dl>)).toContain(">0</dd>");
    const missing = renderToStaticMarkup(<dl><MetricCard label="数量" value={null} /></dl>);
    expect(missing).toContain("—</dd>");
    expect(missing).not.toContain("<a");
  });
  it("keeps help outside navigation and preserves comparison and trend slots", () => {
    const html = renderToStaticMarkup(<dl><MetricCard label="数量" description="实际统计" value={<a href="/orders">0</a>}>
      <dd title="基期">较前期 +1</dd><dd aria-label="每日趋势">趋势</dd>
    </MetricCard></dl>);
    expect(html).toContain("数量的指标说明");
    expect(html).toContain('<a href="/orders">0</a>');
    expect(html).toContain('title="基期"');
    expect(html).toContain('aria-label="每日趋势"');
    expect(html.indexOf("</dt>")).toBeLessThan(html.indexOf("<a "));
  });
});
