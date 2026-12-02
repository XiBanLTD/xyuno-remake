import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { object, str, type Row } from "./infra/api";

const evidenceNames: Record<string, string> = {
  Detail: "检测维度", Type: "维度", Level: "风险等级", Result: "命中结果", Label: "风险标签",
  RiskLevel: "风险等级", Suggestion: "处理建议", Content: "内容", Data: "检测数据",
  AttackLevel: "攻击风险", AttackResult: "攻击证据", SensitiveLevel: "敏感信息风险", SensitiveResult: "敏感信息证据",
  MaliciousUrlLevel: "恶意链接风险", MaliciousUrlResult: "恶意链接证据", Description: "说明",
  Reason: "原因", Text: "文本", Score: "分数", Confidence: "置信度", source: "关联来源", matched_by: "匹配依据",
};
const valueNames: Record<string, string> = {
  contentModeration: "内容合规", promptAttack: "提示词攻击", sensitiveData: "敏感信息", maliciousUrl: "恶意链接", modelHallucination: "模型幻觉",
  high: "高风险", medium: "中风险", low: "低风险", none: "无风险", pass: "通过", review: "建议复核", block: "建议拦截",
  conversation_request: "会话请求", card_metadata: "卡片元数据", request_id: "请求编号", card_id: "卡片编号",
};
const textClass = "min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]";
const present = (value: unknown) => value !== null && value !== undefined && value !== "";
const fieldName = (key: string) => evidenceNames[key] || evidenceNames[key[0]?.toUpperCase() + key.slice(1)] || key;

function parsedValue(value: unknown): unknown {
  if (typeof value !== "string" || !/^[\s]*[\[{]/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** Provider structures vary; retain every returned field without presenting an opaque JSON blob. */
function EvidenceValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) return value.length ? <ul className="grid min-w-0 gap-2">{value.map((item, index) => <li key={index} className="min-w-0 rounded-md border bg-background p-3"><EvidenceValue value={item} /></li>)}</ul> : <span className="text-muted-foreground">暂无明细</span>;
  if (value && typeof value === "object") return <dl className="grid min-w-0 gap-2">{Object.entries(value).map(([key, item]) => <div key={key} className="grid min-w-0 gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-3"><dt className="text-muted-foreground [overflow-wrap:anywhere]">{fieldName(key)}</dt><dd className={textClass}><EvidenceValue value={item} /></dd></div>)}</dl>;
  return <span className={textClass}>{!present(value) ? "未提供" : typeof value === "boolean" ? value ? "是" : "否" : valueNames[str(value)] || str(value)}</span>;
}

function Fields({ items, technical = false }: { items: [string, ReactNode][]; technical?: boolean }) {
  return <dl className="dialog-fields min-w-0">{items.map(([label, value]) => <div key={label} className="min-w-0"><dt>{label}</dt><dd className={`${textClass} ${technical ? "font-mono text-xs leading-5" : ""}`}>{value || <span className="font-sans text-muted-foreground">未提供</span>}</dd></div>)}</dl>;
}

function Section({ title, children, description }: { title: string; children: ReactNode; description?: string }) {
  return <section className="grid min-w-0 gap-3 rounded-lg border p-3 sm:p-4"><div className="grid gap-1"><h3 className="text-sm font-semibold">{title}</h3>{description && <p className="text-xs leading-5 text-muted-foreground">{description}</p>}</div>{children}</section>;
}

export function AuditRecordDetailContent({ record, serviceName, sceneName, reviewStatus, riskTag, associationTag }: {
  record: Row; serviceName: string; sceneName: string; reviewStatus: string; riskTag: ReactNode; associationTag: ReactNode;
}) {
  const provenance = object(object(record.raw).provenance);
  const localReview = record.service_code === "card_publication_review";
  const content = parsedValue(record.content);
  const evidence = parsedValue(record.scan_result);
  const labels = Array.isArray(record.labels) ? record.labels : str(record.labels).split(/[,，]/).map(label => label.trim()).filter(Boolean);
  const detectedAt = record.request_time ? new Date(str(record.request_time)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "未提供";
  return <div className="grid min-w-0 gap-4 text-sm">
    {provenance.kind === "synthetic" && <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">脱敏模拟记录 · 虚拟账号 · 不代表真实用户行为或供应商检测。批次：{str(provenance.batch)}</p>}
    <section aria-label="检测摘要" className="grid min-w-0 gap-3 rounded-lg border bg-muted/30 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2">{localReview ? <Badge variant="outline">{reviewStatus}</Badge> : riskTag}{associationTag}<span className="text-xs text-muted-foreground">{sceneName}</span></div>
      <Fields items={[["检测服务", serviceName], [localReview ? "申请时间" : "检测时间", detectedAt], ...(!localReview ? [["处理建议", present(record.suggestion) ? valueNames[str(record.suggestion)] || str(record.suggestion) : "未提供"] as [string, ReactNode]] : [])]} />
      {localReview && <p className="text-xs leading-5 text-muted-foreground">本地历史发布审核记录，没有云端检测结论。</p>}
    </section>

    <Section title="检测原文" description="保留本次检测内容的原始换行。">
      <div className={`max-h-64 overflow-y-auto rounded-md bg-muted/40 p-3 leading-7 ${textClass}`}>
        {present(content) ? typeof content === "string" ? content : <EvidenceValue value={content} /> : <p className="text-muted-foreground">此记录未提供检测原文。</p>}
      </div>
    </Section>

    <Section title="风险证据">
      <div className="grid gap-2"><p className="text-xs text-muted-foreground">返回标签</p><div className="flex min-w-0 flex-wrap gap-2">{labels.length ? labels.map((label, index) => <Badge key={index} variant="secondary" className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere]">{typeof label === "string" ? label : <EvidenceValue value={label} />}</Badge>) : <p className="text-muted-foreground">未返回风险标签</p>}</div></div>
      {present(evidence) ? <div className="max-h-80 min-w-0 overflow-y-auto rounded-md bg-muted/30 p-3"><EvidenceValue value={evidence} /></div> : <p className="text-muted-foreground">{localReview ? "此发布审核记录没有云端风险证据。" : "未提供检测明细；仅凭标签缺失不能判断内容无风险。"}</p>}
    </Section>

    <Section title="关联信息" description={record.account_id ? "以下为当前记录已关联的对象。" : "此记录尚未可靠关联用户，不计入已关联用户的风险结论。"}>
      <Fields items={[["用户", str(record.account_id)], ["租户", str(record.tenant_id)], ["卡片", str(record.card_id)], ["会话", str(record.conversation_id)]]} />
      {present(record.link_evidence) && <details className="min-w-0 rounded-md border"><summary className="cursor-pointer px-3 py-2 text-xs font-medium">查看关联依据</summary><div className="min-w-0 border-t p-3 text-xs"><EvidenceValue value={parsedValue(record.link_evidence)} /></div></details>}
    </Section>

    <details className="min-w-0 rounded-lg border"><summary className="cursor-pointer px-3 py-3 text-sm font-medium sm:px-4">技术编号</summary><div className="min-w-0 border-t px-3 pb-3 sm:px-4"><Fields technical items={[["记录编号", str(record.id)], ["服务编号", str(record.service_code)], [localReview ? "发布审核编号" : "供应商请求编号", str(record.detection_request_id)], ["供应商数据编号", str(record.data_id)], ["百炼请求编号", str(record.bailian_request_id)]]} /></div></details>
    <details className="min-w-0 rounded-lg border"><summary className="cursor-pointer px-3 py-3 text-sm font-medium sm:px-4">原始响应</summary><div className="grid min-w-0 gap-2 border-t p-3 sm:p-4"><p className="text-xs text-muted-foreground">用于核对供应商返回值，保留未展示的原始字段。</p><pre className={`max-h-72 overflow-y-auto rounded-md bg-muted p-3 text-xs leading-5 ${textClass}`}>{JSON.stringify({ labels: record.labels, content: record.content, suggestion: record.suggestion, scan_result: record.scan_result, link_evidence: record.link_evidence, raw: object(record.raw) }, null, 2)}</pre></div></details>
  </div>;
}
