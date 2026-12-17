import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReportEvidenceSummary } from "../live/domains/workflows/report-target";

describe("举报证据摘要", () => {
  it("直接显示名称与零版本，隐藏空轮次且默认收起", () => {
    const html = renderToStaticMarkup(
      <ReportEvidenceSummary evidence={{
        target_id: "p",
        target_revision: 0,
        target_review_id: null,
        target_evidence: { name: "星河来信", version: 0 },
      }} />,
    );
    expect(html).toContain("星河来信");
    expect(html).toContain("举报时目标版本");
    expect(html).toContain(">0<");
    expect(html).not.toContain("待审轮次");
    expect(html).not.toContain("target_evidence");
    expect(html).not.toContain("open=");
    expect(html).not.toContain("证据版本");
  });

  it("保留不同版本、零轮次、复杂及未知证据，并转义文本", () => {
    const html = renderToStaticMarkup(
      <ReportEvidenceSummary evidence={{
        target_id: "p",
        target_revision: 0,
        target_review_id: 0,
        target_evidence: {
          name: "<script>x</script>",
          version: 2,
          extra: { detail: "保留" },
        },
      }} />,
    );
    expect(html).toContain("证据版本");
    expect(html).toContain(">2<");
    expect(html).toContain("待审轮次");
    expect(html).toContain("保留");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("复杂名称继续通过证据视图呈现", () => {
    const html = renderToStaticMarkup(
      <ReportEvidenceSummary evidence={{
        target_evidence: { name: { nested: "复杂名称" } },
      }} />,
    );
    expect(html).toContain("复杂名称");
    expect(html).not.toContain("{&quot;nested&quot;");
  });
});
