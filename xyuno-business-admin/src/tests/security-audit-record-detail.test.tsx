// @vitest-environment jsdom
import "./ui-controls";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { AuditRecordDetailContent } from "@/live/security-audit-record-detail";

test("检测详情分组阅读原文和结构化证据，技术编号与原始响应默认折叠", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div"); const root = createRoot(host);
  try {
    await act(async () => root.render(<AuditRecordDetailContent record={{ id: "long-".repeat(80), service_code: "query_security_check_pro", risk_level: "high", content: "第一行\n<script>原始内容</script>", labels: "标签一,标签二", scan_result: JSON.stringify({ Detail: [{ Type: "contentModeration", Level: "high", Result: [{ Label: "标签一", Description: "命中内容片段" }] }] }), raw: { retained: "仅用于核对" } }} serviceName="AI 安全护栏" sceneName="用户输入" reviewStatus="" riskTag={<span>高风险</span>} associationTag={<span>未关联</span>} />));
    expect(host.textContent).toContain("第一行\n<script>原始内容</script>");
    expect(host.querySelector("script")).toBeNull();
    const evidence = [...host.querySelectorAll("section")].find(section => section.querySelector("h3")?.textContent === "风险证据")!;
    expect(evidence.textContent).toContain("内容合规"); expect(evidence.textContent).toContain("命中内容片段");
    expect(evidence.querySelector("pre")).toBeNull(); expect(evidence.textContent).not.toContain('"Detail"');
    expect(host.textContent).toContain("尚未可靠关联用户");
    for (const title of ["技术编号", "原始响应"]) {
      const details = [...host.querySelectorAll("details")].find(details => details.querySelector("summary")?.textContent === title)!;
      expect(details.open).toBe(false);
    }
    expect(host.querySelector("pre")?.textContent).toContain("仅用于核对");
  } finally { await act(async () => root.unmount()); }
});

test("供应商非JSON明细和本地审核空证据保留准确说明", async () => {
  const host = document.createElement("div"); const root = createRoot(host);
  const props = { serviceName: "发布审核（本地历史）", sceneName: "卡片发布审核", reviewStatus: "已通过", riskTag: <span>风险未确认</span>, associationTag: <span>已关联</span> };
  try {
    await act(async () => root.render(<AuditRecordDetailContent {...props} record={{ service_code: "card_publication_review", account_id: "account-1" }} />));
    expect(host.textContent).toContain("已通过"); expect(host.textContent).not.toContain("风险未确认");
    expect(host.textContent).toContain("没有云端检测结论"); expect(host.textContent).toContain("此记录未提供检测原文");
    await act(async () => root.render(<AuditRecordDetailContent {...props} record={{ service_code: "query_security_check_pro", scan_result: "{供应商原始的非标准文本" }} />));
    expect(host.textContent).toContain("{供应商原始的非标准文本");
  } finally { await act(async () => root.unmount()); }
});
