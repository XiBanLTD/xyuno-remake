import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { FilterField, ListPanel, SelectControl } from "@xinyuzhou/admin-ui";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAdmin } from "../../auth/session";
import { adminRequest, ApiError, object, rows, str, type Row } from "../../infra/api";
import { useResourceRead } from "../../infra/resource";
import { FormFieldRow } from "../../shared/form-field-row";
import { ListPagination, useUrlNumberedPaging } from "../../shared/lists/list-pagination";
import { useQuery } from "../../infra/query";
import { RequestNotification } from "../../shared/lists/request-notification";
import { canReviewRisk } from "../../security-audit-risk-reviews";
import { auditNumber, auditTime } from "./metrics";
import { AlertSubscriptionDialog } from "./alert-subscription";

const alertPath = "product/security-audit/alerts";
const alertState = {all: "全部状态", open: "待认领", claimed: "已认领", closed: "已关闭"};
const alertType = {r4_exposure: "严重事件已曝光", guardrail_bypass: "强制防护绕过", guardrail_unavailable: "防护持续不可用"};
const reviewQueues = {standard: "普通", focused: "重点", priority: "优先", restricted: "专审"};

export function AuditResponseOperations({start, end, tenant, refreshKey}: {
  start: string; end: string; tenant?: string; refreshKey: number;
}) {
  const {profile} = useAdmin();
  return canReviewRisk(profile ?? {}) ? <AuditOperations start={start} end={end} tenant={tenant} refreshKey={refreshKey} /> : null;
}

function AuditOperations({start, end, tenant, refreshKey}: {
  start: string; end: string; tenant?: string; refreshKey: number;
}) {
  const {profile, token} = useAdmin();
  // Alert filters use their own keys: the dashboard on this route already owns page, status and audit_* keys.
  const [route, patchRoute] = useQuery();
  const paging = useUrlNumberedPaging(route, patchRoute, { page: "alert_page", size: "alert_size" }, 10);
  const { page, pageSize: size } = paging;
  const status = Object.hasOwn(alertState, route.alert_status ?? "") ? route.alert_status : "all";
  const [selection, setSelection] = useState<{row: Row; action: "claim" | "close"}>();
  const [message, setMessage] = useState("");
  const [spotcheck, setSpotcheck] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [spotcheckNotice, setSpotcheckNotice] = useState("");
  const actorId = str(profile.id ?? profile.account_id);
  const scope: Record<string, string> = tenant ? {tenant_id: tenant} : {};
  const alerts = useResourceRead(alertPath + "?" + new URLSearchParams({...scope, page: String(page), page_size: String(size), ...(status === "all" ? {} : {status})}), false);
  const quality = useResourceRead("product/security-audit/review-quality?" + new URLSearchParams({...scope, start_date: start, end_date: end}), false);
  const shownTenant = useRef(tenant);
  useEffect(() => { if (shownTenant.current !== tenant) { shownTenant.current = tenant; paging.first(); } }, [tenant]);
  useEffect(() => {if (refreshKey) {alerts.refresh(); quality.refresh();}}, [refreshKey]);
  const items = rows(alerts.data?.items);
  const total = typeof alerts.data?.total === "number" ? alerts.data.total : undefined;
  const queues = rows(quality.data?.queues);
  const sampling = object(quality.data?.sample_scope);
  const label = (value: unknown) => alertState[str(value) as keyof typeof alertState] ?? "未知";
  return <>
    <ListPanel label="异常告警">
      <div className="flex flex-wrap items-end gap-3">
        <h2 className="mr-auto self-center font-semibold">异常告警</h2>
        <FilterField label="告警状态"><SelectControl aria-label="告警状态" value={status} onValueChange={value => patchRoute({ alert_status: value === "all" ? undefined : value, ...paging.reset })}>
          {Object.entries(alertState).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
        </SelectControl></FilterField>
        <Button asChild variant="outline" size="sm"><Link to="/$module" params={{module:"content-audits"}} search={{tab:"risk"}}>风险复核队列</Link></Button>
        <Button variant="outline" size="sm" onClick={() => setSubscribing(true)}>告警订阅</Button>
        <Button variant="outline" size="sm" onClick={alerts.refresh} disabled={alerts.loading}>刷新告警</Button>
      </div>
      <RequestNotification message={alerts.error} retained={false} onRetry={alerts.refresh} />
      {alerts.loading && <p role="status" className="text-sm text-muted-foreground">正在读取告警…</p>}
      {message && <p role="status" className="text-sm">{message}</p>}
      {alerts.data && (items.length ? <Table aria-label="异常告警列表"><TableHeader><TableRow>
        {["告警编号", "租户", "类别", "等级", "状态", "合并次数", "最近发生", "操作"].map(title => <TableHead key={title}>{title}</TableHead>)}
      </TableRow></TableHeader><TableBody>{items.map(row => <TableRow key={str(row.id)}>
        <TableCell className="max-w-40 whitespace-normal break-all">{str(row.id)}</TableCell><TableCell>{str(row.tenant_id)}</TableCell>
        <TableCell>{alertType[str(row.kind) as keyof typeof alertType] ?? "未知告警"}</TableCell><TableCell>{str(row.level)}</TableCell>
        <TableCell>{label(row.status)}</TableCell><TableCell>{auditNumber(row.count)}</TableCell><TableCell>{auditTime(row.last_at)}</TableCell>
        <TableCell>{str(row.risk_review_id) && <Button size="sm" variant="link" asChild><Link to="/$module" params={{module:"content-audits"}}
          search={{tab:"risk", risk_review_id:str(row.risk_review_id)}}>查看专审工单</Link></Button>}{row.status === "open" && <Button size="sm" variant="outline" onClick={() => setSelection({row, action: "claim"})}>认领告警</Button>}
          {row.status === "claimed" && str(row.claimed_by) === actorId &&
            <Button size="sm" variant="outline" onClick={() => setSelection({row, action: "close"})}>关闭告警</Button>}</TableCell>
      </TableRow>)}</TableBody></Table> : <p className="text-sm text-muted-foreground">没有符合条件的告警。</p>)}
      {alerts.data && <ListPagination page={page} pageSize={size} count={items.length} total={total} loading={alerts.loading}
        hasPrevious={page > 1} hasNext={alerts.data.has_more === true || total !== undefined && page * size < total} onPageChange={paging.goToPage}
        onPageSizeChange={paging.setPageSize} onPrevious={paging.previous} onNext={paging.next} />}
    </ListPanel>
    {subscribing && <AlertSubscriptionDialog close={() => setSubscribing(false)} />}
    {selection && <AlertDialog token={token} {...selection} cancel={() => setSelection(undefined)}
      completed={notice => {setMessage(notice); setSelection(undefined); alerts.refresh();}} />}
    <ListPanel label="人工审核质量">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">人工审核质量</h2>
        <Button variant="outline" size="sm" onClick={() => {setSpotcheckNotice(""); setSpotcheck(true);}}>记录作品抽检</Button>
      </div>
      {spotcheckNotice && <p role="status" className="text-sm">{spotcheckNotice}</p>}
      {spotcheck && <SpotcheckDialog token={token} close={() => setSpotcheck(false)}
        saved={() => {setSpotcheck(false); setSpotcheckNotice("抽检已记录。"); quality.refresh();}} />}
      <p className="text-xs text-muted-foreground">{start} 至 {end}（北京时间）</p>
      <RequestNotification message={quality.error} retained={false} onRetry={quality.refresh} />
      {quality.loading && <p role="status" className="text-sm text-muted-foreground">正在读取人工审核质量…</p>}
      {quality.data && <>
        <p className="text-xs text-muted-foreground">与 AI 一致按「一致数 / 可对照数」展示。专审确认风险只统计专审结论。</p>
        <Table aria-label="人工审核队列质量" className="min-w-[52rem]"><TableHeader><TableRow>
          {["队列", "未结", "最长等待（秒）", "已复核", "人工通过", "人工驳回", "与 AI 一致", "专审确认风险", "改判", "申诉撤销", "处理 P95（秒）"].map(title =>
            <TableHead key={title}>{title}</TableHead>)}
        </TableRow></TableHeader><TableBody>{queues.map(row => {
          const restricted = row.queue === "restricted";
          const agreement = row.comparisons === 0 ? "无法对照"
            : typeof row.comparisons === "number" && typeof row.agreed === "number"
              ? `${auditNumber(row.agreed)} / ${auditNumber(row.comparisons)}` : "未知";
          return <TableRow key={str(row.queue)}>
            <TableCell>{reviewQueues[str(row.queue) as keyof typeof reviewQueues] ?? "未归类"}</TableCell>
            <TableCell>{auditNumber(row.pending)}</TableCell>
            <TableCell>{auditNumber(row.oldest_pending_seconds)}</TableCell>
            <TableCell>{auditNumber(row.reviewed)}</TableCell>
            <TableCell>{restricted ? "—" : auditNumber(row.approved)}</TableCell>
            <TableCell>{restricted ? "—" : auditNumber(row.rejected)}</TableCell>
            <TableCell>{agreement}</TableCell>
            <TableCell>{restricted ? auditNumber(row.confirmed) : "—"}</TableCell>
            <TableCell>{row.comparisons === 0 ? "—" : auditNumber(row.overturned)}</TableCell>
            <TableCell>{auditNumber(row.appeal_reversals)}</TableCell>
            <TableCell>{auditNumber(row.review_p95_seconds)}</TableCell>
          </TableRow>;
        })}</TableBody></Table>
        {!queues.length && <p className="text-sm text-muted-foreground">暂无队列数据。</p>}
        <p className="text-xs text-muted-foreground">抽检范围：{str(sampling.population) || "未知"} · 已抽检 {auditNumber(sampling.sampled)} · 确认漏检 {auditNumber(sampling.found)}{typeof sampling.missing_findings_rate === "number" ? ` · 样本漏检率 ${(100 * sampling.missing_findings_rate).toFixed(1)}%` : ""}</p>
      </>}
    </ListPanel>
  </>;
}

function AlertDialog({token, row, action, cancel, completed}: {
  token: string; row: Row; action: "claim" | "close"; cancel: () => void; completed: (notice: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const done = useRef(false);
  const path = alertPath + "/" + encodeURIComponent(str(row.id));
  const closing = action === "close";
  const label = closing ? "关闭告警" : "认领告警";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (lock.current || conflict || (closing && !reason.trim())) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (unknown) {
        const result = await adminRequest(token, path);
        if (!(Number(result.revision) > Number(row.revision))) {
          setError("尚未查到状态更新，请稍后再核实。");
          return;
        }
        done.current = true;
        completed("已读取最新告警状态。");
        return;
      }
      await adminRequest(token, path + "/" + action, "POST", {revision: Number(row.revision), ...(closing && {reason: reason.trim()})});
      done.current = true;
      completed(closing ? "告警已关闭。" : "告警已认领。");
    } catch (failure) {
      if (!unknown && failure instanceof ApiError) {
        if (failure.status === 409) setConflict(true);
        else if (failure.uncertain && failure.status !== 429) setUnknown(true);
      }
      setError((failure as Error).message);
    } finally {lock.current = false; setBusy(false);}
  }
  return <GuardedDialog title={label} description={str(row.id)} onClose={cancel} completed={done}
    dirty={closing && !!reason.trim()} busy={busy || unknown} footer={
      <Button form="audit-alert-form" type="submit" disabled={busy || conflict || (closing && !reason.trim())}>
        {busy ? "处理中…" : unknown ? "核实告警状态" : "确认" + label}
      </Button>}>
    <form id="audit-alert-form" className="grid gap-3" onSubmit={submit}>
      {closing && <FormFieldRow label="关闭原因" htmlFor="audit-alert-reason">{() => <Textarea id="audit-alert-reason" value={reason}
        maxLength={1000} disabled={busy || unknown} onChange={event => setReason(event.target.value)} />}</FormFieldRow>}
      {unknown && <p role="status" className="text-sm">操作结果待确认，请核实告警状态。</p>}
      {conflict && <p role="status" className="text-sm">告警状态已变化，请关闭后刷新列表。</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  </GuardedDialog>;
}

function SpotcheckDialog({token, close, saved}: {token: string; close: () => void; saved: () => void}) {
  const [caseId, setCaseId] = useState("");
  const [attemptId, setAttemptId] = useState("");
  const [conclusion, setConclusion] = useState("cleared");
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const done = useRef(false);
  const valid = !!caseId.trim() && !!attemptId.trim();
  const disabled = busy || unknown;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (lock.current || !valid) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await adminRequest(token, "product/security-audit/review-quality/spotchecks", "POST", {
        case_id: caseId.trim(), attempt_id: attemptId.trim(), conclusion,
      });
      done.current = true;
      saved();
    } catch (failure) {
      setUnknown(failure instanceof ApiError && failure.uncertain && ![409, 429].includes(failure.status));
      setError((failure as Error).message);
    } finally {lock.current = false; setBusy(false);}
  }
  return <GuardedDialog title="记录作品抽检" description="填写已公开的低风险作品案卷及原送审轮次。" onClose={close}
    completed={done} busy={disabled} dirty={!!caseId.trim() || !!attemptId.trim() || conclusion !== "cleared"}
    footer={<Button form="audit-spotcheck" type="submit" disabled={busy || !valid}>{busy ? "处理中…" : unknown ? "核实并重试原记录" : "保存抽检结果"}</Button>}>
    <form id="audit-spotcheck" onSubmit={submit} className="grid gap-3">
      <FormFieldRow label="案卷 ID" htmlFor="audit-sample-case">{() => <Input id="audit-sample-case" maxLength={512} value={caseId} disabled={disabled} onChange={event => setCaseId(event.target.value)} />}</FormFieldRow>
      <FormFieldRow label="送审轮次 ID" htmlFor="audit-sample-attempt">{() => <Input id="audit-sample-attempt" maxLength={512} value={attemptId} disabled={disabled} onChange={event => setAttemptId(event.target.value)} />}</FormFieldRow>
      <FormFieldRow label="抽检结论" htmlFor="audit-sample-result">{() => <SelectControl id="audit-sample-result" value={conclusion} disabled={disabled} onValueChange={setConclusion}>
        <option value="cleared">未发现违规</option><option value="confirmed">人工确认漏检</option>
      </SelectControl>}</FormFieldRow>
      {unknown && <p role="status" className="text-sm">保存结果待确认，继续操作会原样核对本次记录。</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  </GuardedDialog>;
}
