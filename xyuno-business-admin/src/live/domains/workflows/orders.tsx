import { accountReturnSearch } from "../accounts/account-return";
import { UserReference } from "../accounts/user-reference";
import { ReportDecisionSummary } from "./report-order-summary";
import { AppliedFilters, type AppliedFilterItem } from "../../shared/lists/applied-filters";
import { getActiveTarget } from "../../infra/target";
import { WorkOrderSourceBadge, WorkOrderProgressBadge, WorkOrderConclusionBadge } from "./badges";
import { useTableColumns } from "@/lib/table-columns";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { credits } from "../billing/billing-display";
import { useAdmin } from "../../auth/session";
import { adminRequest, apiPath } from "../../infra/api";
import { TableText } from "@/components/ui/table";
import { ListPagination, useListPaging } from "../../shared/lists/list-pagination";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DetailFields, DetailField } from "../../shared/detail-fields";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { object, rows, str, type Row } from "../../infra/api";
import { DataView } from "../../shared/data-view";
import { FilterField, DataTable, ListPage, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { ListState, ListReadState, ListPageHeader } from "../../shared/lists/list-layout";
import { FilterBar } from "../../shared/lists/filter-bar";
import { FilterFields } from "../../shared/lists/filter-fields";
import { filterFields, ListToolbar } from "../../shared/lists/list-toolbar";
import { OrderChecklist, orderChecks, useCheckConfirmation } from "./checklist";
import { Evidence } from "./evidence";
import { useQuery } from "../../infra/query";
import { CopyLinkButton, useDetailShortcuts } from "../../shared/detail-header";
import { WorkOrderProgress } from "./progress";
import { OrderAction, type Operation } from "./decision";
import { actionNames, conclusionNames, date, domainNames, sourceMatchesDomain, ReadFeedback, selectClass, sourceNames, stateNames, strings, useResource } from "./shared";

const orderPath = "product/work-orders";
const queueNames = { "": "全部工单", available: "待领取", mine: "我的待办", team: "团队待办", due_soon: "即将到期", overdue: "已超时", unassigned: "待配置", exception: "执行异常", completed: "已完成", handled: "我已处理", reviewed: "我已审核" };
/** Remaining time against the order's frozen processing window; only open orders are shown as due or overdue. */
export function dueText(order: Row, now = Date.now()) {
  const due = Date.parse(str(order.due_at));
  if (!Number.isFinite(due) || !["unconfigured", "available", "assigned"].includes(str(order.state))) return undefined;
  const hours = Math.abs(due - now) / 3600000;
  const span = hours >= 24 ? Math.floor(hours / 24) + " 天 " + Math.floor(hours % 24) + " 小时" : hours >= 1 ? Math.floor(hours) + " 小时" : Math.max(1, Math.floor(hours * 60)) + " 分钟";
  return due <= now ? { overdue: true, label: "已超时 " + span } : { overdue: false, label: "剩余 " + span };
}
function titleFor(order: Row) {
  return str(order.display_title).trim() || sourceNames[str(order.source)] || "审核工单";
}
const historyTitles: Record<string, string> = { received: "接收案卷", created: "创建工单", assigned: "分配审核人员", claim: "领取工单", assign: "转派工单", decide: "提交审核决定", transferred: "转派工单",
  check: "确认检查项", check_issue: "发现检查项问题", check_resolved: "重新核对通过", decided: "提交审核决定", executing: "开始执行", completed: "执行完成", unknown: "结果待核实", failed: "执行失败", superseded: "本轮失效", configured: "绑定流程版本" };


function LegacyOrderFields({ children }: { children: ReactNode; className?: string }) {
  return <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:break-all">{children}</dl>;
}
function LegacyOrderField({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

type Neighbors = { previous?: string; next?: string };
function OrderDetail({ id, close, changed, selectNext, scope, neighbors, navigate, split, queueToggle }: { id: string; close: () => void; changed: () => void; selectNext: (id: string) => void; scope: URLSearchParams;
  /** Adjacent orders on the current list page; J/K only browse, they never claim or decide. */
  neighbors: Neighbors; navigate: (id: string) => void; split?: boolean; queueToggle?: ReactNode }) {
  const { token, profile } = useAdmin();
  const [returnQuery] = useQuery();
  const [finding, setFinding] = useState(false);
  const [nextNotice, setNextNotice] = useState("");
  async function findNext() {
    setFinding(true); setNextNotice("");
    const params = new URLSearchParams(scope);
    // Progress and conclusion facets would only match finished orders, so the next to-do keeps type, source and tenant only.
    params.set("queue","mine"); params.set("limit","2");
    for (const key of ["cursor", "sort", "activity_date", "states", "conclusions"]) params.delete(key);
    try {
      const result = await adminRequest(token, apiPath(orderPath, params));
      const next = rows(result.items).find(item => str(item.id) !== id);
      if (next) selectNext(str(next.id));
      else setNextNotice("当前筛选范围内没有其他分配给你的待办。");
    } catch (cause) { setNextNotice((cause as Error).message); }
    finally { setFinding(false); }
  }
  const { page: order, error, refresh, replace, loading } = useResource(orderPath + "/" + encodeURIComponent(id));
  const [operation, setOperation] = useState<Operation>();
  const checkCommand = useCheckConfirmation(replace, str(order?.source));
  useDetailShortcuts({ close, previous: neighbors.previous ? () => navigate(neighbors.previous!) : undefined, next: neighbors.next ? () => navigate(neighbors.next!) : undefined });
  if (!order) return <><Button variant="outline" className="self-start" onClick={close}>返回工单列表</Button><ReadFeedback error={error} refresh={refresh} /></>;
  const v1 = getActiveTarget().version === "v1";
  const report = v1 && order.domain === "report";
  const Fields = v1 ? DetailFields : LegacyOrderFields;
  const Field = v1 ? DetailField : LegacyOrderField;
  const detailDate = (value: unknown) => v1 && value && Number.isNaN(new Date(str(value)).getTime()) ? "-" : date(value);
  const config = object(order.config), state = str(order.state), actor = str(order.actor_id), assignee = str(order.assignee);
  const own = !!actor && assignee === actor, reviewers = strings(config.reviewers);
  const readOnly = state === "completed" || state === "superseded";
  const checks = orderChecks(order), hasIssues = checks.some(check => check.issue);
  const needsChecks = checks.some(check => check.required && !check.issue && !check.confirmation);
  const earlyConclusion = order.domain === "report" ? "dismissed" : order.domain === "payment_review" ? "" : "rejected";
  const saved = () => {
    if (operation) toast.success({ claim: "已领取工单", decide: "审核决定已提交", assign: "工单已转派", reconcile: "已更新执行结果" }[operation]);
    setOperation(undefined); refresh(); changed();
  };
  const orderInfo = (          <details open={!report && readOnly || undefined} className={report ? "border-t px-1 py-3 text-sm" : "mt-4 border-t pt-3"}><summary className="cursor-pointer text-sm font-medium">工单信息</summary>
          <Fields className="mt-3">
            {report && <Field label="工单编号">{id}</Field>}
            <Field label="流程">{str(config.name) || "等待匹配"}{Number(order.version) > 0 && " · 流程版本 " + str(order.version)}</Field>
            <Field label="来源"><WorkOrderSourceBadge value={str(order.source)} /></Field>
            <Field label="当前审核人">{assignee || "未分配"}</Field>
            <Field label="租户">{str(order.tenant_id)}</Field>
            <Field label={order.source === "credit_grant" ? "目标账号" : order.domain === "report" ? "举报人" : order.source === "payment_review" ? "付款账号" : order.source === "notice_grant" || order.source === "creator_settlement" ? "申请人" : "提交用户"}>{v1 && order.source !== "notice_grant" && order.source !== "creator_settlement" ? <UserReference id={str(order.account_id)} tenantId={str(order.tenant_id)} canOpen={profile.access !== "review_tickets"} empty="-" backLabel="审核工单" /> : str(order.account_id)}</Field>
            <Field label="业务对象">{str(order.case_id)}</Field>
            <Field label="提交轮次">{str(order.attempt_id)}</Field>
            <Field label="提交时间">{detailDate(order.created_at)}</Field>
            {v1 && order.due_at != null && <Field label="处理时限">{detailDate(order.due_at)}{dueText(order) && <span className={dueText(order)!.overdue ? " text-destructive" : " text-muted-foreground"}> · {dueText(order)!.label}</span>}</Field>}
            <Field label="通过时间">{order.approved_at ? detailDate(order.approved_at) : "-"}</Field>
            <Field label="审核结论"><WorkOrderConclusionBadge value={str(order.conclusion)} /></Field>
            {order.reason && <Field label="审核原因">{str(order.reason)}</Field>}
            {order.action && <Field label="执行动作">{actionNames[str(order.action)] || str(order.action)}</Field>}
          </Fields>
          </details>);
  const AuditSection = report ? "details" : "section";
  const AuditHeading = report ? "summary" : "h3";
  return <section aria-label="工单详情" className={"grid min-w-0 gap-4 [&_header_p]:break-all" + (v1 ? " [&_header]:min-w-0 [&_header_h1]:[overflow-wrap:anywhere] [&_header_h2]:[overflow-wrap:anywhere]" : "")}><ListPageHeader title={titleFor(order)} description={report ? undefined : (sourceNames[str(order.source)] || "工单") + " · " + id}
    actions={<>{returnQuery.return_account_id && returnQuery.return_account_tenant && <Button variant="outline" asChild><Link to="/$module" params={{module:"accounts"}} search={accountReturnSearch(returnQuery)}>返回用户档案</Link></Button>}{state === "completed" && <Button disabled={finding} onClick={findNext}>下一条我的待办</Button>}
      <Button variant="outline" disabled={!neighbors.previous} aria-keyshortcuts="K" title="上一条（K）" onClick={() => navigate(neighbors.previous!)}>上一条</Button>
      <Button variant="outline" disabled={!neighbors.next} aria-keyshortcuts="J" title="下一条（J）" onClick={() => navigate(neighbors.next!)}>下一条</Button>
      <CopyLinkButton />{queueToggle}
      <Button variant="outline" aria-keyshortcuts="Escape" title="返回工单列表（Esc）" onClick={close}>返回工单列表</Button><Button variant="outline" disabled={loading || checkCommand.busy} onClick={refresh}>刷新详情</Button></>} />
    {error && <ReadFeedback error={error} refresh={refresh} />}
    {nextNotice && <p role="status" className="text-sm">{nextNotice}</p>}
    <section className={report ? "grid min-w-0 gap-4" : split ? "grid gap-4 2xl:grid-cols-[minmax(0,1fr)_minmax(18rem,0.58fr)]" : "grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.58fr)]"}>
      <div className="grid min-w-0 content-start gap-4"><Evidence order={order} /></div>
      <div className={report ? "grid min-w-0 content-start gap-0 [&>section]:mb-4" : "grid min-w-0 content-start gap-4"}>
        <OrderChecklist order={order} command={checkCommand} canConfirm={own && !readOnly} />
        <section className="rounded-lg border p-4"><div className="flex items-center justify-between"><h2 className="font-semibold">工单处理</h2><WorkOrderProgressBadge value={state} /></div>
          {v1 && <WorkOrderProgress state={state} />}
          {report && <ReportDecisionSummary order={order} />}
          {state === "unconfigured" && <p className="mt-3 text-sm">此工单尚未匹配已发布流程。{!!order.can_manage && <Link to="/$module" params={{ module: "workflows" }} search={{domain:str(order.domain),source:str(order.source),...(order.tenant_id ? {tenant_id:str(order.tenant_id)} : {})}} className="ml-1 text-primary underline">前往流程配置</Link>}</p>}
          {state === "insufficient" && <p className="mt-3 text-sm">材料不足，暂不能提交审核。</p>}
          {(state === "unknown" || state === "failed") && <div role={state === "failed" ? "alert" : "status"}
            className={"mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm " + (state === "failed" ? "border-destructive/40 bg-destructive/5" : "border-warning/40 bg-warning/5")}>
            <p className="min-w-0">{state === "failed" ? "审核决定已保存，动作执行失败。原因见执行回执，确认后请核实执行结果。" : "审核决定已保存，动作结果待核实。核实前不要按成功继续处理。"}</p>
            {(own || !!order.can_manage) && <Button size="sm" disabled={checkCommand.locked} onClick={() => setOperation("reconcile")}>核实执行结果</Button>}
          </div>}
          {!readOnly && <div className={report ? "mt-4 flex flex-wrap gap-2 [&_button:disabled]:order-last" : "mt-4 flex flex-wrap gap-2"}>
            {reviewers.includes(actor) && <Button variant={report && state !== "available" ? "outline" : "default"} disabled={state !== "available" || checkCommand.locked} onClick={() => setOperation("claim")}>领取工单</Button>}
            {own && <Button disabled={state !== "assigned" || checkCommand.locked} onClick={() => setOperation("decide")}>审核处理</Button>}
            {!!order.can_manage && <Button variant="outline" disabled={!["available", "assigned"].includes(state) || checkCommand.locked} onClick={() => setOperation("assign")}>转派工单</Button>}
            {(own || !!order.can_manage) && !["unknown", "failed"].includes(state) && <Button variant={report && !["unknown", "failed", "executing"].includes(state) ? "outline" : "default"} disabled={!["unknown", "failed", "executing"].includes(state) || checkCommand.locked} onClick={() => setOperation("reconcile")}>核实执行结果</Button>}
          </div>}

          {!report && orderInfo}
        </section>
        {report && order.error != null && <div role="alert" className="rounded-lg border border-destructive p-3"><DataView data={order.error} /></div>}
        {report && orderInfo}
        {v1 && order.source === "credit_grant" && order.account_id && profile.access !== "review_tickets" && <Link className="text-sm text-primary underline" to="/$module" params={{module:"billing"}} search={{view:"wallet",account_id:str(order.account_id),tenant_id:str(order.tenant_id),ledger_entry_id:state === "completed" && order.conclusion === "approved" ? str(object(order.result).entry_id) : undefined,work_order_id:id}}>{state === "completed" && order.conclusion === "approved" && object(order.result).entry_id ? "查看目标钱包与对应流水" : "查看目标钱包"}</Link>}
        {order.source === "credit_grant" && state === "completed" && order.conclusion === "rejected" && <p className="rounded-lg border p-4 text-sm">申请已驳回，本次未入账。</p>}
        {(order.result != null || !!order.error) && <AuditSection className={report ? "border-t px-1 py-3 text-sm" : "rounded-lg border p-4"}><AuditHeading className={report ? "cursor-pointer text-sm font-medium" : "mb-2 font-semibold"}>执行回执</AuditHeading>
          {!report && order.error != null && <DataView data={order.error} />}{order.result != null && (order.source === "credit_grant" && state === "completed" ? (
            object(order.result).entry_id && (!v1 || order.conclusion === "approved" && object(order.result).amount_microcredits != null && object(object(order.result).wallet).balance != null) ? <p className="break-words text-sm">{v1 ? "执行回执（待钱包流水核验）：" : "已到账"} {credits(object(order.result).amount_microcredits)} 积分 · 流水编号 {str(object(order.result).entry_id)} · 入账后余额 {credits(object(object(order.result).wallet).balance)} 积分</p> :
            <DataView data={order.result} />) : <DataView data={order.result} />)}</AuditSection>}
        <AuditSection className={report ? "border-t px-1 py-3 text-sm" : "rounded-lg border p-4"}><AuditHeading className={report ? "cursor-pointer text-sm font-medium" : "mb-3 font-semibold"}>操作时间线</AuditHeading>
          <ol className={"grid gap-3" + (v1 ? " min-w-0 [&_li]:min-w-0 [&_li]:[overflow-wrap:anywhere] [&_li_p]:whitespace-pre-wrap" : "")}>{rows(order.history).map((entry, i) => <li key={i} className="border-s-2 ps-3 text-sm">
            <strong>{historyTitles[str(entry.event)] || stateNames[str(entry.event)] || str(entry.event)}</strong> <time className={"text-xs text-muted-foreground" + (v1 ? " block" : "")}>{v1 ? detailDate(entry.at) : date(entry.at)}</time>
            {entry.title && <div>{str(entry.title)}</div>}{entry.actor && <div>操作人 {str(entry.actor)}</div>}{entry.assignee && <div>{entry.strategy === "round_robin" ? "系统轮流分配给 " : "审核人 "}{str(entry.assignee)}</div>}
            {v1 ? <>{entry.reason && <p><span className="text-muted-foreground">理由：</span>{str(entry.reason)}</p>}{entry.message && <p><span className="text-muted-foreground">说明：</span>{str(entry.message)}</p>}</> : (entry.reason || entry.message) && <p>{str(entry.reason || entry.message)}</p>}</li>)}</ol>
          {!rows(order.history).length && <p className="text-sm text-muted-foreground">暂无操作记录。</p>}</AuditSection>
      </div></section>
    {operation && <OrderAction order={order} operation={operation} initialConclusion={operation === "decide" && (needsChecks || hasIssues) ? earlyConclusion : ""} close={() => setOperation(undefined)} saved={saved} />}</section>;
}

const wideQuery = "(min-width: 1280px)";
function useWideLayout() {
  return useSyncExternalStore(listener => {
    if (typeof window.matchMedia !== "function") return () => undefined;
    const media = window.matchMedia(wideQuery);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, () => typeof window.matchMedia === "function" && window.matchMedia(wideQuery).matches);
}
const splitKey = "xyuno:business:work-orders:split:v1";
function useSplitPreference() {
  const [value, setValue] = useState(() => { try { return window.localStorage.getItem(splitKey) !== "off"; } catch { return true; } });
  return [value, (next: boolean) => {
    try { if (next) window.localStorage.removeItem(splitKey); else window.localStorage.setItem(splitKey, "off"); } catch { /* the choice still applies to this page */ }
    setValue(next);
  }] as const;
}
/** Read-only queue beside the detail: the current list page only, so J/K and this list agree. */
function OrderQueue({ items, selected, open, hasMore }: { items: Row[]; selected: string; open: (id: string) => void; hasMore: boolean }) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => { current.current?.scrollIntoView?.({ block: "nearest" }); }, [selected]);
  return <nav aria-label="当前页工单" className="sticky top-20 grid max-h-[calc(100dvh-6rem)] min-w-0 content-start gap-1 overflow-y-auto rounded-lg border bg-card p-2">
    <p className="px-2 py-1 text-xs text-muted-foreground">当前页 {items.length} 条{hasMore ? "，其他页请返回列表翻页" : ""} · J／K 切换</p>
    {items.map(row => {
      const id = str(row.id), active = id === selected;
      return <button key={id} ref={active ? current : undefined} type="button" aria-current={active ? "true" : undefined} onClick={() => open(id)}
        className="grid min-w-0 gap-1 rounded-md px-2 py-2 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-accent aria-[current]:text-accent-foreground">
        <span className="truncate font-medium">{titleFor(row)}</span>
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><WorkOrderProgressBadge value={str(row.state)} /><span className="truncate">#{id}</span></span>
      </button>;
    })}
    {!items.some(row => str(row.id) === selected) && <p className="px-2 py-1 text-xs text-muted-foreground">当前工单不在本页列表中。</p>}
  </nav>;
}

export function WorkOrdersPage({ fixedSource = "", allowedSources }: { fixedSource?: string; allowedSources?: string[] } = {}) {
  const [query, patch] = useQuery();
  return <WorkOrderList query={fixedSource ? { ...query, domain: fixedSource === "publication" ? "review" : fixedSource, source: fixedSource } : query} patch={patch} fixedSource={fixedSource} allowedSources={allowedSources} />;
}
function WorkOrderList({ query, patch, fixedSource, allowedSources }: { fixedSource: string; allowedSources?: string[]; query: Record<string, string>; patch: (next: Record<string, string | undefined>) => void }) {
  const { profile } = useAdmin();
  const queueControlId = useId();
  const restricted = profile.access === "review_tickets";
  const domain = query.domain || "", source = query.source || "", queue = query.queue || "", selected = query.record || "";
  const tenant = query.tenant_id || "";
  const [sort,onChange]=useState<TableSort>(null);
  const paging=useListPaging(JSON.stringify([domain,source,queue,tenant,sort,query.states,query.conclusions,query.activity_date]));
  const params = new URLSearchParams({ cursor: paging.cursor, limit: String(paging.pageSize) });
  if(sort) params.set("sort",sort.columnId+":"+sort.direction);
  function facet(key: "states" | "conclusions", names: Record<string,string>) {
    return { options: Object.entries(names), values: query[key]?.split(",") ?? [],
      onChange: (values: string[]) => patch({[key]: values.join(",") || undefined, record: undefined}) };
  }
  for (const key of ["states","conclusions"]) if (query[key]) params.set(key, query[key]);
  if (["handled", "reviewed"].includes(queue) && query.activity_date) params.set("activity_date", query.activity_date);
  if (domain) params.set("domain", domain);
  if (source) params.set("source", source);
  if (queue) params.set("queue", queue);
  if (tenant) params.set("tenant_id", tenant);
  const { page, error, refresh: refreshList, loading } = useResource(apiPath(orderPath, params));
  // Queue totals use the list's filters without queue or paging; unknown totals read as "—", never as zero.
  const countParams = new URLSearchParams(params);
  for (const key of ["cursor", "limit", "sort", "queue"]) countParams.delete(key);
  const counts = useResource(getActiveTarget().version === "v1" ? apiPath(orderPath + "/counts", countParams) : "");
  const queueCount = (key: string) => {
    if (!counts.page || counts.error) return "—";
    const value = object(counts.page.counts)[key || "all"];
    return typeof value === "number" ? value.toLocaleString("zh-CN") : "—";
  };
  const refresh = () => { refreshList(); counts.refresh(); };
  const items = rows(page?.items);
  const v1 = getActiveTarget().version === "v1";
  const Filters = v1 ? FilterBar : "div";
  const appliedItems: AppliedFilterItem[] = [];
  const clearPatch: Record<string, undefined> = {};
  const removeFilter = (next: Record<string, string | undefined>) => patch({ ...next, record: undefined });
  const filterLabel = (names: Record<string, string>, value: string) => Object.prototype.hasOwnProperty.call(names, value) ? names[value] : value;
  const addApplied = (item: AppliedFilterItem, keys = [item.key]) => {
    appliedItems.push(item);
    for (const key of keys) clearPatch[key] = undefined;
  };
  if (v1) {
    for (const [key, label, names] of [["states", "进度", stateNames], ["conclusions", "结论", { undecided: "未决定", ...conclusionNames }]] as const) {
      for (const value of [...new Set((params.get(key) || "").split(",").filter(Boolean))]) {
        addApplied({ key: key + ":" + value, label, value: filterLabel(names, value),
          onRemove: () => removeFilter({ [key]: query[key].split(",").filter(item => item !== value).join(",") || undefined }) }, [key]);
      }
    }
    if (!fixedSource) {
      if (domain) addApplied({ key: "domain", label: "类型", value: filterLabel(domainNames, domain), onRemove: () => removeFilter({ domain: undefined, source: undefined }) }, ["domain", "source"]);
      if (source) addApplied({ key: "source", label: "来源", value: filterLabel(sourceNames, source), onRemove: () => removeFilter({ source: undefined }) });
    }
    if (params.has("activity_date")) addApplied({ key: "activity_date", label: "操作日期（北京时间）", value: params.get("activity_date")!, onRemove: () => removeFilter({ activity_date: undefined }) });
    if (tenant && page?.actor_tenant_id === null) addApplied({ key: "tenant_id", label: "租户", value: tenant, onRemove: () => removeFilter({ tenant_id: undefined }) });
  }
  const filtered = v1 && (appliedItems.length > 0 || !!tenant);
  const clearApplied = () => removeFilter(clearPatch);
  const columns: DataColumn<Row>[] = [
    { id: "order", header: "工单", cell: row =>
      <button data-order-id={str(row.id)} onClick={() => openOrder(str(row.id))} className="block w-full min-w-0 max-w-48 text-start font-medium text-primary underline-offset-4 hover:underline sm:max-w-80">
        <TableText interactive className="block max-w-full">{titleFor(row)}</TableText>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
          <span className="shrink-0"><WorkOrderSourceBadge value={str(row.source)} /></span>
          <span className="min-w-0 truncate" title={str(row.id)}>#{str(row.id)}</span>
        </span>
      </button> },
    { id: "state", filter: facet("states",stateNames), header: "进度", cell: row => <WorkOrderProgressBadge value={str(row.state)} /> },
    { id: "conclusion", filter: facet("conclusions",{undecided:"未决定", ...conclusionNames}), header: "结论", cell: row => <WorkOrderConclusionBadge value={str(row.conclusion)} /> },
    { id: "assignee", header: "租户 / 审核人", cell: row => <TableText>
      {str(row.tenant_id)}<span className="text-xs text-muted-foreground"> · {str(row.assignee) || "未分配"}</span>
    </TableText> },
    { id: "created_at", sortable:true, header: "提交时间", cell: row => { const due = v1 ? dueText(row) : undefined;
      return <TableText>{date(row.created_at)}{due && <span className={"block text-xs " + (due.overdue ? "text-destructive" : "text-muted-foreground")}>{due.label}</span>}</TableText>; } },
    { id: "approved_at", header: "通过时间", cell: row => row.approved_at ? date(row.approved_at) : "-" },
  ];
  const prefs = useTableColumns("business", "work-orders", columns);
  const wide = useWideLayout();
  const [splitPreference, setSplitPreference] = useSplitPreference();
  const split = wide && splitPreference;
  // Returning from a detail puts focus and scroll back on the order that was opened.
  const returnTo = useRef<{ id: string; scroll: number }>(undefined);
  const openOrder = (id: string) => {
    if (!selected) returnTo.current = { id, scroll: window.scrollY };
    else if (returnTo.current) returnTo.current.id = id;
    patch({ record: id });
  };
  const closeOrder = () => patch({ record: undefined });
  useEffect(() => {
    const target = returnTo.current;
    if (selected || !target || !page) return;
    returnTo.current = undefined;
    window.scrollTo({ top: target.scroll });
    [...document.querySelectorAll<HTMLElement>("[data-order-id]")].find(element => element.dataset.orderId === target.id)?.focus({ preventScroll: true });
  }, [selected, page]);
  const at = items.findIndex(row => str(row.id) === selected);
  const neighbors: Neighbors = at < 0 ? {} : { previous: at > 0 ? str(items[at - 1].id) : undefined, next: at < items.length - 1 ? str(items[at + 1].id) : undefined };
  if (selected) {
    const detail = <OrderDetail key={selected} id={selected} close={closeOrder} changed={refresh} scope={params} neighbors={neighbors} navigate={openOrder} split={split}
      selectNext={record => patch({record, queue:"mine", activity_date: undefined})}
      queueToggle={wide && <Button variant="outline" aria-pressed={split} onClick={() => setSplitPreference(!split)}>{split ? "收起队列" : "并排显示队列"}</Button>} />;
    return split ? <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)]">
      <OrderQueue items={items} selected={selected} open={openOrder} hasMore={!!page?.next_cursor || paging.page > 1} />
      {detail}
    </div> : detail;
  }
  return <ListPage
    pagination={page && <ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous}
        hasNext={!!page.next_cursor} onNext={() => paging.next(str(page.next_cursor))}
        count={items.length} total={typeof page.total === "number" ? page.total : undefined} />}
    filters={<ListToolbar actions={!restricted && <Button variant="outline" asChild><Link to="/$module" params={{ module: "workflows" }} search={{ domain: domain || undefined, source: source || undefined, tenant_id: tenant || undefined }}>查看流程配置</Link></Button>} embedded refresh={refresh} loading={loading}
      below={getActiveTarget().version === "v1" && ["handled", "reviewed"].includes(queue) && <p className="mt-2 text-sm text-muted-foreground">按本人{query.activity_date ? "在所选北京时间日期内" : ""}的{queue === "reviewed" ? "审核" : "处理"}操作筛选，同一工单只计一次，与工单提交时间无关。</p>}>
      <Filters className={filterFields}>
        <FilterFields pinnedCount={0} items={[
          { id: "queue", label: "队列", pinned: true, active: true, node: <FilterField label="队列">
          <SelectControl id={v1 ? queueControlId : undefined} className={selectClass + " text-foreground"} value={queue} onValueChange={e => patch({ queue: e || undefined, activity_date: ["handled", "reviewed"].includes(e) ? query.activity_date : undefined })}>
            {Object.entries(queueNames).filter(([key]) => key !== "unassigned" || !!page?.can_manage).map(([value, label]) => <option value={value} key={value}>{v1 ? label + " · " + queueCount(value) : label}</option>)}
          </SelectControl>
        </FilterField> },
          ...(["handled", "reviewed"].includes(queue) ? [{ id: "activity_date", label: "操作日期", pinned: true, active: !!query.activity_date, node: <DatePicker label="操作日期（北京时间）" value={query.activity_date || ""} onChange={value => patch({ activity_date: value || undefined })} /> }] : []),
          { id: "domain", label: "类型", pinned: true, active: !!domain, node: <FilterField label="类型">
          <SelectControl className={selectClass + " text-foreground"} value={domain} disabled={!!fixedSource} onValueChange={e => patch({ domain: e || undefined, source: undefined })}>
            <option value="">全部类型</option>{Object.entries(domainNames).filter(([key]) => (!fixedSource || sourceMatchesDomain(fixedSource, key)) && (!allowedSources || allowedSources.some(source => sourceMatchesDomain(source, key)))).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </SelectControl>
        </FilterField> },
          { id: "source", label: "来源", pinned: true, active: !!source, node: <FilterField label="来源">
          <SelectControl className={selectClass + " text-foreground"} value={source} disabled={!!fixedSource} onValueChange={e => patch({ source: e || undefined })}>
            <option value="">全部来源</option>{Object.entries(sourceNames).filter(([key]) => ((!fixedSource || key === fixedSource) && (!allowedSources || allowedSources.includes(key))) && sourceMatchesDomain(key, domain)).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </SelectControl>
        </FilterField> },
          ...(page?.actor_tenant_id === null ? [{ id: "tenant_id", label: "租户", active: !!tenant, onClear: () => patch({ tenant_id: undefined, record: undefined }), node: <FilterField label="租户"><Input key={tenant} aria-label="租户 ID" placeholder="全部租户，回车查询" defaultValue={tenant} className="h-8 w-40"
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); patch({tenant_id:e.currentTarget.value.trim() || undefined, record: undefined}); } }}
          onBlur={e => { const next = e.currentTarget.value.trim(); if (next !== tenant) patch({tenant_id:next || undefined, record: undefined}); }}/></FilterField> }] : []),
        ]} />
      </Filters>
    </ListToolbar>}>
    {v1 && <AppliedFilters items={appliedItems} onClear={clearApplied} focusOnEmpty={() => document.getElementById(queueControlId)?.focus()} />}
    {fixedSource && <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">旧环境{fixedSource === "report" ? "举报" : fixedSource === "publication" ? "作品投稿" : "创作者申请"}自动进入审核工单；审核决定在旧环境执行，结果待核实时请沿原工单核实。</p>}
    {v1 ? <ListReadState loading={loading} error={error} retained={!!page} retry={refresh} label="工单" /> :
      (!page || error) && <ReadFeedback error={error} refresh={refresh} />}
    {page &&
      <DataTable columnEditor={prefs.editor} sorting={{value:sort,onChange}} className="min-w-[48rem]" rows={items} empty={<ListState title={filtered ? "没有符合条件的工单" : "当前队列没有工单"} description={filtered ? "请调整筛选条件后重试。" : undefined}
        action={filtered && v1 && appliedItems.length > 0 && <Button type="button" variant="outline" onClick={clearApplied}>清除筛选</Button>} />} columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={(paging.page - 1) * paging.pageSize} rowKey={row => str(row.id)} />}
  </ListPage>;
}
