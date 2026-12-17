import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkOrderConclusionBadge, WorkOrderProgressBadge, WorkOrderSourceBadge } from "./badges";

describe("work order domain badges", () => {
  it("keeps a saved approval separate from an unconfirmed execution", () => {
    const html = renderToStaticMarkup(<><WorkOrderProgressBadge value="unknown" /><WorkOrderConclusionBadge value="approved" /></>);
    expect(html).toContain("结果待核实");
    expect(html).toContain("审核通过");
    expect(renderToStaticMarkup(<WorkOrderProgressBadge value="unknown" />)).not.toContain("data-tone=\"success\"");
  });
  it("retains unknown raw values instead of reporting an undecided conclusion", () => {
    expect(renderToStaticMarkup(<WorkOrderConclusionBadge value="future_decision" />)).toContain("future_decision");
    expect(renderToStaticMarkup(<WorkOrderProgressBadge value="审核通过" />)).not.toContain("data-tone=\"success\"");
  });
  it("uses the same source label without treating a report as failed", () => {
    const html = renderToStaticMarkup(<WorkOrderSourceBadge value="report" />);
    expect(html).toContain("举报处理");
    expect(html).not.toContain("data-tone=\"danger\"");
    expect(renderToStaticMarkup(<WorkOrderSourceBadge value="new_source" />)).toContain("new_source");
  });
});
