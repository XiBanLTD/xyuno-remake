import { FilterBar } from "./shared/lists/filter-bar";
import { ListToolbar } from "./shared/lists/list-toolbar";
import { AuditRiskTag, RiskReviewStateBadge, RiskReviewConclusionBadge } from './security-audit-badges';
import { useQuery } from "./infra/query";
import { useState, useEffect, useRef } from "react";
import { Link } from "@tanstack/react-router";
import { ListPanel } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { FormFieldRow } from "./shared/form-field-row";
import { Input } from "@/components/ui/input";
import { useAdmin } from "./auth/session";
import {
  adminRequest,
  ApiError,
  object,
  rows,
  str,
  type Row,
} from "./infra/api";
import { useAuditData } from "./security-audit-data";
import { RequestNotification } from "./shared/lists/request-notification";
import { useCloseGuard } from "@/components/shared/use-close-guard";
import { GuardedDialog } from "@/components/shared/dialog";

export const riskDateSearch = (value: unknown): { start_date?: string; end_date?: string } => {
  if (typeof value !== "string") return {};
  // PostgreSQL timestamptz text includes a space, microseconds and hour-only offsets.
  const parts = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(value);
  if (!parts) return {};
  const offset = parts[4] === "Z" ? "Z" : parts[4].length === 3 ? parts[4] + ":00" : parts[4].replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const iso = parts[1] + "T" + parts[2] + (parts[3] ? "." + parts[3].slice(0, 3).padEnd(3, "0") : "") + offset;
  if (!Number.isFinite(Date.parse(iso))) return {};
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return day <= today ? { start_date: day, end_date: day } : {};
};
export const hasRiskIdentity = (row: Row) => [row.account_id, row.tenant_id].every(value => typeof value === "string" && value.length > 0 && !/\s/.test(value));
export const canDisposeRisk = (row: Row, profile: Row) => profile.role === "superadmin" && hasRiskIdentity(row) && row.state === "confirmed" && row.counts_as_user_violation === true && row.direction === "input" && object(row.evidence).input_attribution === "current_user" && (!object(row.evidence).direction || object(row.evidence).direction === "input") && !!str(row.id) && !!str(row.audit_record_id);
const reviewTime = (value: unknown) => {
  if (!value) return "—";
  const parsed = new Date(str(value));
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
};

export const canReviewRisk = (profile: Row) =>
  profile.role === "superadmin" ||
  (["dealer", "reviewer"].includes(str(profile.role)) && !!profile.tenant_id &&
    [profile.permissions, profile.capabilities].some(
      (value) =>
        Array.isArray(value) && value.includes("product.security-risk.review"),
    ));
export const riskAttribution = (row: Row) =>
  ({
    current_user: "当前用户输入",
    mixed_context: "混合上下文（不可归因用户）",
    model_output: "模型输出",
  })[str(object(row.evidence).input_attribution)] ||
  (row.direction === "output" ? "模型输出" : "输入归属未确认");
const reviewNote = (row: Row) => {
  const attribution = str(object(row.evidence).input_attribution);
  if (row.direction === "output" || attribution === "model_output")
    return "模型输出风险不计为用户违规，复核结论不会自动处罚账号。";
  if (attribution === "mixed_context")
    return "混合上下文无法归因于当前用户，不计为用户违规。";
  if (attribution === "current_user")
    return "当前用户输入风险须经人工复核确认后才计为用户违规，复核结论不会自动处罚账号。";
  return "输入归属尚未确认，不计为用户违规；请先核实关联证据。";
};
function riskLabels(value: unknown): string {
  let labels = value;
  if (typeof labels === "string" && labels.trim().startsWith("[")) {
    try {
      labels = JSON.parse(labels);
    } catch {
      return str(labels);
    }
  }
  return Array.isArray(labels)
    ? labels
        .map((label) => str(label))
        .filter(Boolean)
        .join("、") || "—"
    : str(labels) || "—";
}
function Review({
  item,
  close,
  saved,
}: {
  item: Row;
  close: () => void;
  saved: () => void;
}) {
  const { token, target, profile } = useAdmin();
  const read = useAuditData(
    "/risk-reviews/" + encodeURIComponent(str(item.id)),
  );
  const [query, patchQuery] = useQuery();
  const [accessLost, setAccessLost] = useState(false);
  const candidate = accessLost ? undefined : read.data;
  const record = candidate && str(candidate.id) === str(item.id) && (!query.audit_record_id || str(candidate.audit_record_id) === query.audit_record_id) && (!query.account_id || str(candidate.account_id) === query.account_id) && (!query.tenant_id || str(candidate.tenant_id) === query.tenant_id) ? candidate : undefined;
  const [reason, setReason] = useState("");
  const [supportCase, setSupportCase] = useState("");
  const normalizedCase = supportCase.trim();
  const appeals = rows(record?.appeals);
  const linkedCase = appeals.some(appeal => appeal.support_case_id === normalizedCase);
  const validCase = /^ticket_[a-zA-Z0-9-]+$/.test(normalizedCase) && normalizedCase.length <= 160;
  const dirty = !!reason.trim() || !!normalizedCase;
  const sameReview = (latest: Row) => !!record && latest.id === record.id &&
    latest.audit_record_id === record.audit_record_id && latest.account_id === record.account_id &&
    latest.tenant_id === record.tenant_id;
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState("");
  const navigateAudit = () => {
    if (!record || !str(record.audit_record_id)) return;
    const evidence = object(record.evidence);
    patchQuery({ tab: query.audit_record_id ? (query.audit_return_tab === "card" ? "card" : "conversation") : record.direction === "card" || evidence.card_id && !evidence.conversation_id ? "card" : "conversation", record_id: str(record.audit_record_id), risk_return_id: query.audit_record_id ? undefined : str(record.id), risk_review_id: undefined, audit_record_id: undefined, audit_return_tab: undefined });
  };
  const completed = useRef(false);
  // GuardedDialog alone blocks history navigation; this guard only confirms its explicit action.
  const navigationCompleted = useRef(true);
  const navigationGuard = useCloseGuard(() => { completed.current = true; navigateAudit(); }, dirty, busy || blocked, undefined, navigationCompleted);
  const clearHandledDraft = (latest: Row) => {
    if (latest.state !== "pending") {
      completed.current = true;
      setReason("");
    }
  };
  function noteAccessLoss(error: unknown) {
    if (error instanceof ApiError && [401, 403].includes(error.status)) {
      setAccessLost(true);
      setBlocked(false);
      setReason("");
      setSupportCase("");
    }
  }
  function acceptAppeal(latest: Row) {
    setSupportCase("");
    setReason("");
    completed.current = false;
    read.replace(latest);
    saved();
  }
  async function verify() {
    setBusy(true);
    try {
      const latest = await adminRequest(
        token,
        "product/security-audit/risk-reviews/" +
          encodeURIComponent(str(item.id)),
        "GET",
        undefined,
        undefined,
        target,
      );
      if (latest.id !== item.id || (read.data && (latest.audit_record_id !== read.data.audit_record_id ||
        latest.account_id !== read.data.account_id || latest.tenant_id !== read.data.tenant_id)))
        throw Error("工单与原账号或租户不符，无法核实。");
      if (normalizedCase && rows(latest.appeals).some(appeal => appeal.support_case_id === normalizedCase)) {
        acceptAppeal(latest);
      } else {
        if (!normalizedCase) clearHandledDraft(latest);
        read.replace(latest);
        saved();
      }
      setAccessLost(false);
      setBlocked(false);
      setError("");
    } catch (e) {
      noteAccessLoss(e);
      setError(e instanceof Error ? e.message : "核实失败");
    } finally {
      setBusy(false);
    }
  }
  async function decide(conclusion: string) {
    if (
      !record ||
      record.state !== "pending" ||
      busy ||
      blocked ||
      read.loading ||
      completed.current ||
      !reason.trim()
    )
      return;
    setBusy(true);
    setError("");
    try {
      await adminRequest(
        token,
        "product/security-audit/risk-reviews/" +
          encodeURIComponent(str(item.id)) +
          "/decision",
        "POST",
        { revision: record.revision, conclusion, reason: reason.trim() },
        undefined,
        target,
      );
      completed.current = true;
      setReason("");
      saved();
      close();
    } catch (e) {
      noteAccessLoss(e);
      setError(e instanceof Error ? e.message : "提交失败");
      if (!(e instanceof ApiError) || e.uncertain || e.status === 409)
        setBlocked(true);
    } finally {
      setBusy(false);
    }
  }
  async function linkAppeal() {
    if (!record || record.state === "pending" || !hasRiskIdentity(record) ||
      busy || blocked || read.loading || read.error || !validCase || linkedCase) return;
    setBusy(true);
    setError("");
    try {
      const latest = await adminRequest(token,
        "product/security-audit/risk-reviews/" + encodeURIComponent(str(item.id)) + "/appeal",
        "POST", { revision: record.revision, support_case_id: normalizedCase }, undefined, target);
      if (!sameReview(latest) || !rows(latest.appeals).some(appeal => appeal.support_case_id === normalizedCase))
        throw Error("申诉关联回执尚未确认，请核实工单。");
      acceptAppeal(latest);
    } catch (e) {
      noteAccessLoss(e);
      setError(e instanceof Error ? e.message : "申诉关联失败");
      if (!(e instanceof ApiError) || e.uncertain || e.status === 409) setBlocked(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <GuardedDialog
      completed={completed}
      title="风险人工复核"
      onClose={() => { completed.current = true; close(); }}
      dirty={dirty}
      busy={busy || blocked}
      wide scrollBody
    >
      <RequestNotification
        message={read.error || error}
        retained={!!record}
        onRetry={() => void verify()}
      />
      {navigationGuard.confirmation}
      {candidate && !record && <p role="alert">工单与关联审计不匹配，或账号、租户筛选不符，无法展示或复核。</p>}
      {blocked && (
        <Button variant="outline" disabled={busy} onClick={() => void verify()}>
          核实本工单最新结果
        </Button>
      )}
      {!candidate && !read.error && !accessLost && <p role="status">正在读取复核工单…</p>}
      {record && (
        <div className="grid min-w-0 gap-4 break-words text-sm [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <RiskReviewStateBadge value={record.state} />
            <span className="inline-flex items-center gap-2"><span className="whitespace-nowrap">原检测等级</span><AuditRiskTag value={object(record.evidence).risk_level} /></span>
            <span>{riskAttribution(record)}</span>
            <span>账号 {str(record.account_id)}</span>
          </div>
          <p>{reviewNote(record)}</p>
          {record.evidence === null && <p role="status">未核实关联证据</p>}
          <section className="grid min-w-0 gap-2 rounded-lg border p-3 sm:grid-cols-2" aria-label="AI检测建议">
            <h3 className="font-semibold sm:col-span-2">AI 检测建议</h3>
            <p>风险分类：{riskLabels(object(record.evidence).labels)}</p>
            <p>检测状态：{({ detected: "已检测", unconfirmed: "待确认" } as Record<string,string>)[str(object(record.evidence).status)] || "未提供"}</p>
            <p>处理建议：{({ pass: "建议通过", review: "建议复核", block: "建议拦截", watch: "建议观察", mask: "建议脱敏", unconfirmed: "建议待确认" } as Record<string,string>)[str(object(record.evidence).suggestion)] || str(object(record.evidence).suggestion) || "未提供"}</p>
            <p>策略判定：{typeof object(record.evidence).allowed === "boolean" ? object(record.evidence).allowed ? "策略允许" : "策略拒绝" : "未提供"}</p>
            <p className="text-xs text-muted-foreground sm:col-span-2">策略判定不代表内容已经实际交付或曝光。</p>
          </section>
          {record.state !== "pending" && <section className="grid min-w-0 gap-2 rounded-lg border p-3" aria-label="人工复核结论">
            <h3 className="font-semibold">人工复核结论</h3>
            <RiskReviewConclusionBadge value={record.state} />
            <p>操作人：{str(record.reviewer_id) || "未提供"}</p>
            <p>处理时间：{reviewTime(record.decided_at)}</p>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">人工理由：{str(record.reason) || "尚未填写"}</p>
          </section>}
          {(appeals.length > 0 || record.state !== "pending" && hasRiskIdentity(record)) && <section className="grid gap-3 rounded-lg border p-3" aria-label="关联申诉">
            <h3 className="font-semibold">关联申诉</h3>
            {appeals.length > 0 && <ol className="grid gap-3">
              {appeals.map(appeal => {
                const prior = object(appeal.prior_decision);
                return <li key={str(appeal.support_case_id)} className="grid gap-1 rounded-md border p-3">
                  <p className="font-medium">客服案卷 {str(appeal.support_case_id)}</p>
                  <p className="text-muted-foreground">{reviewTime(appeal.linked_at)} · {str(appeal.linked_by) || "未提供"}</p>
                  <p>原复核结论 <RiskReviewConclusionBadge value={prior.state} /></p>
                  <p>原操作人 {str(prior.reviewer_id) || "未提供"} · {reviewTime(prior.decided_at)}</p>
                  {str(prior.reason) && <p className="whitespace-pre-wrap">{str(prior.reason)}</p>}
                </li>;
              })}
            </ol>}
            {record.state !== "pending" && hasRiskIdentity(record) && <form className="grid gap-2" onSubmit={e => {
              e.preventDefault(); void linkAppeal();
            }}>
              <FormFieldRow label="客服案卷编号" htmlFor="risk-appeal-case" description="关联同一租户、同一账号的客服案卷后，工单将重新进入复核。">
                {describedBy => <Input id="risk-appeal-case" aria-describedby={describedBy} value={supportCase}
                  disabled={busy || blocked} maxLength={160} onChange={e => setSupportCase(e.target.value)} />}
              </FormFieldRow>
              {linkedCase && <p role="status">这个客服案卷已关联。</p>}
              <div className="flex justify-end"><Button type="submit" variant="outline" disabled={busy || blocked || read.loading || !!read.error || !validCase || linkedCase}>关联申诉</Button></div>
            </form>}
          </section>}
          {record.state !== "pending" && hasRiskIdentity(record) && object(record.evidence).input_attribution !== "mixed_context" && <Button variant="outline" asChild><Link to="/$module" params={{ module: "user-safety" }} search={{ account_id: str(record.account_id), tenant_id: str(record.tenant_id), ...riskDateSearch(object(record.evidence).request_time) }}>用户风险画像</Link></Button>}
          {canDisposeRisk(record, profile) && (
              <Button variant="outline" asChild>
                <Link
                  to="/$module"
                  params={{ module: "accounts" }}
                  search={{
                    record: str(record.account_id),
                    risk_review_id: str(record.id),
                    audit_record_id: str(record.audit_record_id),
                    ...riskDateSearch(object(record.evidence).request_time),
                    tenant_id: str(record.tenant_id),
                  }}
                >
                  人工账号处置
                </Link>
              </Button>
            )}
          {record.state === "pending" && (
            <>
              <FormFieldRow label="复核理由" htmlFor="risk-review-reason">
                {(describedBy) => <Textarea
                  id="risk-review-reason"
                  aria-describedby={describedBy}
                  maxLength={2000}
                  value={reason}
                  disabled={busy || blocked}
                  onChange={(e) => setReason(e.target.value)}
                />}
              </FormFieldRow>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={
                    busy ||
                    blocked ||
                    read.loading ||
                    !reason.trim() ||
                    !!read.error
                  }
                  onClick={() => void decide("confirmed")}
                >
                  确认风险
                </Button>
                <Button
                  variant="outline"
                  disabled={
                    busy ||
                    blocked ||
                    read.loading ||
                    !reason.trim() ||
                    !!read.error
                  }
                  onClick={() => void decide("dismissed")}
                >
                  驳回风险
                </Button>
                {record.evidence !== null && str(record.audit_record_id) && <Button variant="outline" className="ml-auto" disabled={busy || blocked} onClick={navigationGuard.requestClose}>{query.audit_record_id ? "返回关联审计" : "查看关联审计"}</Button>}
              </div>
            </>
          )}
          {record.state !== "pending" && record.evidence !== null && str(record.audit_record_id) && <Button variant="outline" disabled={busy || blocked} onClick={navigationGuard.requestClose}>{query.audit_record_id ? "返回关联审计" : "查看关联审计"}</Button>}
          <details className="min-w-0 rounded-lg border p-3"><summary className="cursor-pointer font-medium">对象、检测请求与版本</summary>
          <dl className="mt-3 grid min-w-0 gap-3">
            {[
              ["工单编号", record.id],
              ["工单版本", record.revision],
              ["审计编号", record.audit_record_id],
              ["卡片编号", object(record.evidence).card_id],
              ["会话编号", object(record.evidence).conversation_id],
              ["操作编号", object(record.evidence).operation_id],
              ["请求编号", object(record.evidence).request_id],
              ["策略版本", object(record.evidence).policy_version],
              ["模型版本", object(record.evidence).model_version],
              ["内容摘要（SHA-256）", object(record.evidence).content_sha256],
              ["检测模式", ({ enforce: "强制执行", observe: "观察" } as Record<string,string>)[str(object(record.evidence).mode)] || "未提供"],
              ["创建时间", reviewTime(record.created_at)],

              ["模型", object(record.evidence).model_id],
              ["策略", object(record.evidence).policy_ref],
              ["风险分类", riskLabels(object(record.evidence).labels)],
              ["检测请求", object(record.evidence).detection_request_id],
              ["检测时间", reviewTime(object(record.evidence).request_time)],
            ].map(([label, value]) => (
              <div key={str(label)} className="min-w-0">
                <dt className="text-muted-foreground">{str(label)}</dt>
                <dd className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {str(value) || "—"}
                </dd>
              </div>
            ))}
          </dl></details>
        </div>
      )}
    </GuardedDialog>
  );
}
export function RiskReviewsPage() {
  const { profile, target } = useAdmin();
  const allowed = target.version === "v1" && canReviewRisk(profile);
  if (!allowed) return <p role="status">当前账号没有安全风险复核权限。</p>;
  return <RiskQueue />;
}
function RiskQueue() {
  const [query, patchQuery] = useQuery();
  const [account, setAccount] = useState(query.account_id || "");
  useEffect(() => setAccount(query.account_id || ""), [query.account_id]);
  const page = query.audit_record_id ? 1 : Math.max(1, Number(query.risk_page) || 1);
  const setPage = (value: number) => patchQuery({ risk_page: String(value) });
  const selected = query.risk_review_id ? { id: query.risk_review_id } : undefined;
  const clearSelected = () => patchQuery({ risk_review_id: undefined });
  const params = new URLSearchParams({ page: String(page) });
  for (const key of ["account_id", "tenant_id", "audit_record_id"])
    if (query[key]?.trim()) params.set(key, query[key].trim());
  const read = useAuditData("/risk-reviews?" + params);
  const items = rows(read.data?.items).filter(item => (!query.audit_record_id || str(item.audit_record_id) === query.audit_record_id) && (!query.account_id || str(item.account_id) === query.account_id) && (!query.tenant_id || str(item.tenant_id) === query.tenant_id));
  return (
    <ListPanel label="风险复核工单">
      <h2 className="font-semibold">风险复核工单</h2>
      <ListToolbar
        embedded
        refresh={read.refresh}
        loading={read.loading}
        below={query.audit_record_id && (
          <div className="mt-2 flex min-w-0 flex-wrap items-center gap-3 text-sm">
            <span className="min-w-0 break-all">
              关联审计：{query.audit_record_id}
            </span>
            <Button
              variant="outline"
              onClick={() =>
                patchQuery({
                  tab:
                    query.audit_return_tab === "card" ? "card" : "conversation",
                  record_id: query.audit_record_id,
                  audit_record_id: undefined,
                  audit_return_tab: undefined,
                })
              }
            >
              返回关联审计
            </Button>
          </div>
        )}
      >
        <FilterBar
          className="flex-1 flex-nowrap sm:max-w-sm"
          onSubmit={(e) => {
            e.preventDefault();
            patchQuery({
              account_id: account.trim() || undefined,
              risk_page: undefined,
            });
          }}
        >
          <Input
            className="min-w-0 flex-1"
            aria-label="账号编号"
            placeholder="按账号编号查询"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          />
          <Button type="submit" variant="outline" className="shrink-0">
            查询
          </Button>
        </FilterBar>
      </ListToolbar>
      <RequestNotification
        message={read.error}
        retained={!!read.data}
        onRetry={read.refresh}
      />
      {read.loading && !read.data && <p role="status">正在读取风险队列…</p>}
      <div className="@container min-w-0">
        {items.length > 0 && <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_12rem] gap-4 border-b pb-2 text-xs text-muted-foreground @[54rem]:grid" aria-hidden="true">
          <span>账号 / 审计编号</span><span>风险归因</span><span>复核状态</span><span>人工结论</span><span>操作</span>
        </div>}
        <ul className="min-w-0 divide-y" aria-label="风险复核队列">
          {items.map((item) => (
            <li key={str(item.id)} className="grid min-w-0 gap-3 py-3 text-sm @[54rem]:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_12rem] @[54rem]:items-center @[54rem]:gap-4">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-medium">{str(item.account_id) || "账号未提供"}</p>
                <p className="mt-1 text-xs text-muted-foreground">审计 {str(item.audit_record_id) || "—"}</p>
              </div>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <span className="mr-2 text-xs text-muted-foreground @[54rem]:hidden">风险归因</span>{riskAttribution(item)}
              </div>
              <div className="min-w-0">
                <span className="mr-2 text-xs text-muted-foreground @[54rem]:hidden">复核状态</span><RiskReviewStateBadge value={item.state} />
              </div>
              <div className="min-w-0">
                <span className="mr-2 text-xs text-muted-foreground @[54rem]:hidden">人工结论</span><RiskReviewConclusionBadge value={item.state} />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => { patchQuery({ risk_review_id: str(item.id) }); }}>
                  {item.state === "pending" ? "查看与复核" : "查看详情"}
                </Button>
                {hasRiskIdentity(item) && object(item.evidence).input_attribution !== "mixed_context" && (
                  <Button size="sm" variant="ghost" asChild>
                    <Link to="/$module" params={{ module: "user-safety" }} search={{ account_id: str(item.account_id), tenant_id: str(item.tenant_id) }}>
                      用户画像
                    </Link>
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
      {read.data && !items.length && <p>暂无符合条件的风险工单</p>}
      <div className="flex items-center gap-3">
        <Button
          variant="outline"
          disabled={page === 1 || read.loading}
          onClick={() => setPage(page - 1)}
        >
          上一页
        </Button>
        <span>第 {page} 页</span>
        <Button
          variant="outline"
          disabled={items.length < 25 || read.loading}
          onClick={() => setPage(page + 1)}
        >
          下一页
        </Button>
      </div>
      {selected && (
        <Review
          key={str(selected.id)}
          item={selected}
          close={clearSelected}
          saved={read.refresh}
        />
      )}
    </ListPanel>
  );
}
