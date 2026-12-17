// @vitest-environment jsdom
import "./ui-controls";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { AuditRecordDetailContent } from "@/live/security-audit-record-detail";

test("普通详情展示脱敏摘要，即使响应带有原文与供应商证据也不渲染", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div"); const root = createRoot(host);
  try {
    await act(async () => root.render(<AuditRecordDetailContent record={{ id: "long-".repeat(80), service_code: "query_security_check_pro", risk_level: "high", content: "第一行\n<script>原始内容</script>", labels: "标签一,标签二", scan_result: JSON.stringify({ Detail: [{ Type: "contentModeration", Level: "high", Result: [{ Label: "标签一", Description: "命中内容片段" }] }] }), raw: { retained: "仅用于核对" } }} serviceName="AI 安全护栏" sceneName="用户输入" reviewStatus="" riskTag={<span>高风险</span>} associationTag={<span>未关联</span>} />));
    expect(host.textContent).not.toContain("第一行");
    expect(host.querySelector("script")).toBeNull();
    const evidence = [...host.querySelectorAll("section")].find(section => section.querySelector("h3")?.textContent === "风险证据")!;
    expect(evidence.textContent).toContain("标签一");
    expect(evidence.textContent).not.toContain("命中内容片段");
    expect(host.textContent).not.toContain("仅用于核对");
    expect(host.textContent).toContain("尚未可靠关联用户");
    const ids = [...host.querySelectorAll("details")].find(details => details.querySelector("summary")?.textContent === "技术编号")!;
    expect(ids.open).toBe(false);
    expect(host.textContent).not.toContain("原始响应");
  } finally { await act(async () => root.unmount()); }
});

test("供应商非 JSON 明细不展示，本地审核空证据保留准确说明", async () => {
  const host = document.createElement("div"); const root = createRoot(host);
  const props = { serviceName: "发布审核（本地历史）", sceneName: "卡片发布审核", reviewStatus: "已通过", riskTag: <span>风险未确认</span>, associationTag: <span>已关联</span> };
  try {
    await act(async () => root.render(<AuditRecordDetailContent {...props} record={{ service_code: "card_publication_review", account_id: "account-1" }} />));
    expect(host.textContent).toContain("已通过"); expect(host.textContent).not.toContain("风险未确认");
    expect(host.textContent).toContain("没有云端检测结论"); expect(host.textContent).toContain("此记录未提供检测原文");
    await act(async () => root.render(<AuditRecordDetailContent {...props} record={{ service_code: "query_security_check_pro", scan_result: "{供应商原始的非标准文本" }} />));
    expect(host.textContent).not.toContain("{供应商原始的非标准文本");
  } finally { await act(async () => root.unmount()); }
});

test('实时摘要解析标签并区分策略与建议，无原文显示紧凑说明', async()=>{
 const host=document.createElement('div');const root=createRoot(host);
 const render=(status:string)=>act(async()=>root.render(<AuditRecordDetailContent record={{labels:'["标签甲","标签乙"]',suggestion:'review',raw:{source:'realtime_guardrail',allowed:true,mode:'observe',status,model_version:0,policy_version:8}}} serviceName="安全护栏" sceneName="用户输入" reviewStatus="" riskTag={null} associationTag={null}/>));
 try{await render('detected');const summary=host.querySelector('[aria-label="检测摘要"]')!;expect(summary.textContent).toContain('策略允许（不代表已交付）');expect(summary.textContent).toContain('仅观察');expect(summary.textContent).toContain('已检测');expect(host.textContent).not.toContain('仅凭标签缺失');await render('unconfirmed');expect(host.querySelector('[aria-label="检测摘要"]')?.textContent).toContain('待确认');expect(host.textContent).toContain('仅展示检测摘要与证据');const badges=[...host.querySelectorAll('section')].find(x=>x.textContent?.includes('返回标签'))!;expect(badges.textContent).not.toContain('["标签甲"');await render('future_status');expect(host.querySelector('[aria-label="检测摘要"]')?.textContent).toContain('未确认（future_status）');}finally{await act(async()=>root.unmount());}
});
