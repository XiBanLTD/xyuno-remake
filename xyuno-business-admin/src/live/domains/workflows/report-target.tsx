import { useEffect, useRef, useState } from "react";
import { date } from "./shared";
import { Badge } from "@/components/ui/badge";
import { DataView } from "../../shared/data-view";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { object, rows, str, type Row } from "../../infra/api";
import { useResourceRead } from "../../infra/resource";
import { display } from "../../shared/display";

export function ReportTarget({ order }: { order: Row }) {
  const evidence = object(order.evidence);
  const publicationId = evidence.target_type === "publication" ? str(evidence.target_id) : "";
  const accountId = str(evidence.target_account_id);
  const publication = useResourceRead(publicationId ? "product/publications/" + encodeURIComponent(publicationId) + "?statuses=published,withdrawn" : "");
  const account = useResourceRead(accountId ? "product/accounts/" + encodeURIComponent(accountId) : "");
  const identity = [str(order.id), str(order.revision), accountId, str(order.tenant_id)].join(":");
  const accountMatches = account.data?.id === accountId && account.data?.tenant_id === order.tenant_id;
  const suspendReceipt = order.state === "completed" && order.conclusion === "upheld" && rows(object(order.result).action_results).some(effect => effect.action === "suspend" && effect.status === "applied" && effect.target_id === accountId);
  const contrary = suspendReceipt && accountMatches && account.data?.product_status === "active";
  const completedAt = Math.max(...rows(order.history).filter(entry => entry.event === "completed").map(entry => Date.parse(str(entry.at))).filter(Number.isFinite));
  const syncedAt = Date.parse(str(account.data?.synced_at));
  const freshSync = Number.isFinite(completedAt) && Number.isFinite(syncedAt) && syncedAt >= completedAt && account.data?.sync_state === "synced";
  const [verified, setVerified] = useState("");
  const attempted = useRef("");
  useEffect(() => {
    if (!contrary || account.loading || account.error || attempted.current === identity) return;
    const timer = setTimeout(() => {
      attempted.current = identity;
      setVerified(identity);
      account.refresh();
    }, 4000);
    return () => clearTimeout(timer);
  }, [identity, contrary, account.loading, account.error, account.refresh]);
  const stateName = (value: unknown) => ({ published: "已发布", withdrawn: "已撤回", taken_down: "已下架", suspended: "已停用", active: "正常", approved: "已通过", rejected: "已驳回", pending: "待审核", hidden: "已隐藏" }[str(value)] || "状态未知");
  return <section className="grid min-w-0 gap-3 rounded-lg border p-4 text-sm [overflow-wrap:anywhere]" aria-label="举报证据">
    <div className="grid gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold">举报原因</h2>
        <p className="min-w-0 text-xs text-muted-foreground">举报人：{str(order.account_id) || "未提供"} · {date(order.submitted_at || order.created_at)}</p>
      </div>
      <p className="whitespace-pre-wrap text-base font-medium">{str(evidence.reason) || "未提供"}</p>
    </div>
    <div className="grid min-w-0 gap-2">
      {evidence.target_type !== "publication" && <p>{display(evidence.target_type, "target_type")} · {str(evidence.target_id)}</p>}
      <ReportEvidenceSummary evidence={evidence} />
    </div>
    <div aria-label="举报对象当前状态" className="grid min-w-0 gap-3 border-t pt-3">
    <h3 className="font-medium">处置对象</h3>
    {([ ["作品", publicationId, publication, "publications"], ["被举报账号", accountId, account, "accounts"] ] as const).map(([label, id, read, module]) => {
      const matched = read.data && str(read.data.id || read.data.publication_id) === id && (module === "publications" ? str(read.data.account_id) === accountId : str(read.data.tenant_id) === str(order.tenant_id));
      return <div key={module} className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
        <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
        <div className="grid min-w-0 flex-[1_1_12rem] gap-1">
          <p>{matched && str(read.data?.name || read.data?.title) && <span className="font-medium">{str(read.data?.name || read.data?.title)} · </span>}<span className="text-xs text-muted-foreground">{id || "无可读取的关联对象"}</span></p>
          {id && (read.loading ? <p role="status">正在读取当前状态…</p> : read.error ? <p role="alert">状态未确认：{read.error}</p> : matched ? <div className="flex flex-wrap items-center gap-2">
            {module === "accounts" && contrary ? <span role="status">{!freshSync ? "停用回执已确认，账号状态待同步" : verified !== identity ? "当前状态与停用回执不一致，正在重新核对" : "当前正常，与历史停用回执不同"}</span> : <Badge tone={read.data?.product_status === "suspended" || read.data?.moderation_status === "taken_down" ? "danger" : read.data?.product_status === "active" || read.data?.status === "published" ? "success" : "neutral"}>{module === "publications" && read.data?.moderation_status === "taken_down" ? "已下架" : stateName(read.data?.[module === "accounts" ? "product_status" : "status"])}</Badge>}
            {module === "accounts" && !(contrary && !freshSync) && <span className="text-xs text-muted-foreground">{read.data?.sync_state === "synced" ? "已同步" : "同步未确认"}</span>}
            {module === "publications" && read.data?.moderation_status !== "taken_down" && <span className="text-xs text-muted-foreground">审核状态：{stateName(read.data?.moderation_status)}</span>}
          </div> : <p role="alert">状态未确认：关联对象或归属不一致</p>)}
        </div>
        {id && <div className="ml-auto flex shrink-0 items-center gap-2">
          {matched && !read.error && !read.loading && <Link className="text-xs text-primary underline" to="/$module" params={{module}} search={{record:id,tenant_id:str(order.tenant_id),work_order_id:str(order.id)}}>查看{label}</Link>}
          <Button size="sm" variant="ghost" disabled={read.loading} onClick={read.refresh} aria-label={"刷新" + label + "状态"}>刷新</Button>
        </div>}
      </div>;
    })}
    </div>
  </section>;
}


export function ReportEvidenceSummary({ evidence }: { evidence: Row }) {
  const snapshot = object(evidence.target_evidence);
  const name = [snapshot.name, snapshot.title].find(value => typeof value === "string" && value.trim());
  const fields: [string, Row[string], string][] = [
    ["目标名称", name, "name"],
    ["目标标识", evidence.target_id, "target_id"],
    ["举报时目标版本", evidence.target_revision, "target_revision"],
  ];
  const consumed = new Set<string>();
  for (const key of ["name", "title", "id", "revision", "version", "text", "content", "description", "reason", "statement"]) {
    const value = snapshot[key];
    if (value == null || typeof value === "object") continue;
    consumed.add(key);
    if ((key === "name" || key === "title") && value === fields[0][1]) continue;
    if (key === "id" && value === evidence.target_id) continue;
    if ((key === "revision" || key === "version") && value === evidence.target_revision) continue;
    fields.push([({
      name:"证据名称",
      title:"证据标题",
      id:"证据标识",
      revision:"证据修订版本",
      version:"证据版本",
      text:"证据文本",
      content:"证据内容",
      description:"证据说明",
      reason:"证据原因",
      statement:"证据陈述"} as Record<string,string>)[key], value, key]);
  }
  if (evidence.target_review_id != null && str(evidence.target_review_id).trim()) fields.push(["举报时待审轮次", evidence.target_review_id, "target_review_id"]);
  const remainder = Object.fromEntries(Object.entries(snapshot).filter(([key]) => !consumed.has(key)));
  return (
    <details>
      <summary className="cursor-pointer text-xs text-muted-foreground">举报时的证据与版本</summary>
      <dl className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
        {fields.map(([label, value, key]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              {display(value, key) || "—"}
            </dd>
          </div>
        ))}
      </dl>
      {Object.keys(remainder).length > 0 && (
        <div className="mt-3"><DataView data={remainder} /></div>
      )}
      {evidence.target_evidence != null && (typeof evidence.target_evidence !== "object" || Array.isArray(evidence.target_evidence)) && (
        <div className="mt-3"><DataView data={evidence.target_evidence} /></div>
      )}
    </details>
  );
}
