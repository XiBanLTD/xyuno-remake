// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ModelMetrics } from "@/live/domains/analytics/statistics-summary";

test.each(["0", "2", undefined])("用量核对仅突出非零待处理异常（%s）", count => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<ModelMetrics overview data={{model: {
    conflict_count: count,
    pending_usage_count: count,
    pending_reconcile_count: count,
    reserved_count: "3",
    tokens_per_known_user: "120",
    charged_microcredits: "1000000",
  }}} />);
  const value = (label: string) => [...host.querySelectorAll("dt")]
    .find(item => item.textContent === label)?.nextElementSibling;
  for (const label of ["记录冲突请求", "待补用量", "结果待核对"])
    expect(value(label)?.classList.contains("text-warning")).toBe(count === "2");
  for (const label of ["处理中（已预留）", "完整记录用户人均 Token", "账本实扣（积分）"])
    expect(value(label)?.classList.contains("text-warning")).toBe(false);
  expect(host.querySelector("details, summary")).toBeNull();
  expect(host.querySelector("h3")?.textContent).toBe("用量核对");
  expect(host.querySelector('[aria-label="待补用量的指标说明"]')).not.toBeNull();
});
