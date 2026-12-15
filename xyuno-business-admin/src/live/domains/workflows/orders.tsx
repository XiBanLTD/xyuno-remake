import { getActiveTarget } from "../../infra/target";
import { workflowStatusTone } from './status-tone';
import { useTableColumns } from "@/lib/table-columns";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { credits } from "../billing/billing-display";
import { useAdmin } from "../../auth/session";
import { adminRequest } from "../../infra/api";
import { TableText } from "@/components/ui/table";
import { ListPagination, useListPaging } from "../../shared/lists/list-pagination";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { object, rows, str, type Row } from "../../infra/api";
import { DataView } from "../../shared/data-view";
import { FilterField, DataTable, ListPage, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { ListEmpty, ListPageHeader } from "../../shared/lists/list-layout";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { OrderChecklist, orderChecks, useCheckConfirmation } from "./checklist";
import { Evidence } from "./evidence";
import { useQuery } from "../../infra/query";
import { OrderAction, type Operation } from "./decision";
import { actionNames, conclusionNames, date, domainNames, sourceMatchesDomain, ReadFeedback, selectClass, sourceNames, stateNames, strings, useResource } from "./shared";

const orderPath = "product/work-orders";
const queueNames = { "": "全部工单", available: "待领取", mine: "我的待办", team: "团队待办", unassigned: "待配置", exception: "执行异常", completed: "已完成", handled: "我已处理", reviewed: "我已审核" };
function titleFor(order: Row) {
  return str(order.display_title).trim() || sourceNames[str(order.source)] || "审核工单";
}
const historyTitles: Record<string, string> = { received: "接收案卷", created: "创建工单", assigned: "分配审核人员", claim: "领取工单", assign: "转派工单", decide: "提交审核决定", transferred: "转派工单",
  check: "确认检查项", check_issue: "发现检查项问题", check_resolved: "重新核对通过", decided: "提交审核决定", executing: "开始执行", completed: "执行完成", unknown: "结果待核实", failed: "执行失败", superseded: "本轮失效", configured: "绑定流程版本" };

function OrderDetail({ id, close, changed, selectNext, scope }: { id: string; close: () => void; changed: () => void; selectNext: (id: string) => void; scope: URLSearchParams }) {
  const { token } = useAdmin();
  const [finding, setFinding] = useState(false);
  const [nextNotice, setNextNotice] = useState("");
  async function findNext() {
    setFinding(true); setNextNotice("");
    const params = new URLSearchParams(scope);
    params.set("queue","mine"); params.set("limit","1"); params.delete("cursor"); params.delete("sort"); params.delete("activity_date");
    try {
      const result = await adminRequest(token, orderPath + "?" + params);
      const [next] = rows(result.items);
      if (next) selectNext(str(next.id));
      else setNextNotice("当前筛选范围内没有其他分配给你的待办。");
    } catch (cause) { setNextNotice((cause as Error).message); }
    finally { setFinding(false); }
  }
  const { page: order, error, refresh, replace, loading } = useResource(orderPath + "/" + encodeURIComponent(id));
  const [operation, setOperation] = useState<Operation>();
  const checkCommand = useCheckConfirmation(replace, str(order?.source));
  if (!order) return <><Button variant="outline" className="self-start" onClick={close}>返回工单列表</Button><ReadFeedback error={error} refresh={refresh} /></>;
  const config = object(order.config), state = str(order.state), actor = str(order.actor_id), assignee = str(order.assignee);
  const own = !!actor && assignee === actor, reviewers = strings(config.reviewers);
  const readOnly = state === "completed" || state === "superseded";
  const checks = orderChecks(order), hasIssues = checks.some(check => check.issue);
  const needsChecks = checks.some(check => check.required && !check.issue && !check.confirmation);
  const earlyConclusion = order.domain === "report" ? "dismissed" : "rejected";
  const saved = () => { setOperation(undefined); refresh(); changed(); };
  return <section aria-label="工单详情" className="grid min-w-0 gap-4 [&_header_p]:break-all"><ListPageHeader title={titleFor(order)} description={(sourceNames[str(order.source)] || "工单") + " · " + id}
    actions={<>{state === "completed" && <Button disabled={finding} onClick={findNext}>下一条我的待办</Button>}<Button variant="outline" onClick={close}>返回工单列表</Button><Button variant="outline" disabled={loading || checkCommand.busy} onClick={refresh}>刷新详情</Button></>} />
    {error && <ReadFeedback error={error} refresh={refresh} />}
    {nextNotice && <p role="status" className="text-sm">{nextNotice}</p>}
    <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.58fr)]">
      <div className="min-w-0"><Evidence order={order} /></div>
      <div className="grid min-w-0 content-start gap-4">
        <OrderChecklist order={order} command={checkCommand} canConfirm={own && !readOnly} />
        <section className="rounded-lg border p-4"><div className="flex items-center justify-between"><h2 className="font-semibold">工单处理</h2><Badge tone={workflowStatusTone(state)}>{stateNames[state] || state}</Badge></div>
          {state === "unconfigured" && <p className="mt-3 text-sm">此工单尚未匹配已发布流程。{!!order.can_manage && <Link to="/$module" params={{ module: "workflows" }} search={{domain:str(order.domain),source:str(order.source),...(order.tenant_id ? {tenant_id:str(order.tenant_id)} : {})}} className="ml-1 text-primary underline">前往流程配置</Link>}</p>}
          {state === "insufficient" && <p className="mt-3 text-sm">材料不足，暂不能提交审核。</p>}
          {state === "unknown" && <p role="status" className="mt-3 text-sm">审核决定已保存，动作结果待核实。</p>}
          {!readOnly && <div className="mt-4 flex flex-wrap gap-2">
            {reviewers.includes(actor) && <Button disabled={state !== "available" || checkCommand.locked} onClick={() => setOperation("claim")}>领取工单</Button>}
            {own && <Button disabled={state !== "assigned" || checkCommand.locked} onClick={() => setOperation("decide")}>审核处理</Button>}
            {!!order.can_manage && <Button variant="outline" disabled={!["available", "assigned"].includes(state) || checkCommand.locked} onClick={() => setOperation("assign")}>转派工单</Button>}
            {(own || !!order.can_manage) && <Button disabled={!["unknown", "failed", "executing"].includes(state) || checkCommand.locked} onClick={() => setOperation("reconcile")}>核实执行结果</Button>}
          </div>}
          <details open={readOnly || undefined} className="mt-4 border-t pt-3"><summary className="cursor-pointer text-sm font-medium">工单信息</summary>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:break-all">
            <dt>流程</dt><dd>{str(config.name) || "等待匹配"}{Number(order.version) > 0 && " · 流程版本 " + str(order.version)}</dd>
            <dt>当前审核人</dt><dd>{assignee || "未分配"}</dd><dt>租户</dt><dd>{str(order.tenant_id)}</dd><dt>{order.source === "credit_grant" ? "目标账号" : "提交用户"}</dt><dd>{str(order.account_id)}</dd>
            <dt>业务对象</dt><dd>{str(order.case_id)}</dd><dt>提交轮次</dt><dd>{str(order.attempt_id)}</dd><dt>提交时间</dt><dd>{date(order.created_at)}</dd>
            <dt>通过时间</dt><dd>{order.approved_at ? date(order.approved_at) : "-"}</dd>
            <dt>审核结论</dt><dd>{conclusionNames[str(order.conclusion)] || "未决定"}</dd>
            {order.reason && <><dt>审核原因</dt><dd>{str(order.reason)}</dd></>}
            {order.action && <><dt>执行动作</dt><dd>{actionNames[str(order.action)] || str(order.action)}</dd></>}
          </dl>
          </details>
        </section>
        {order.source === "credit_grant" && state === "completed" && order.conclusion === "rejected" && <p className="rounded-lg border p-4 text-sm">申请已驳回，本次未入账。</p>}
        {(order.result != null || !!order.error) && <section className="rounded-lg border p-4"><h3 className="mb-2 font-semibold">执行回执</h3>
          {order.error != null && <DataView data={order.error} />}{order.result != null && (order.source === "credit_grant" && state === "completed" ? (
            object(order.result).entry_id ? <p className="break-words text-sm">已到账 {credits(object(order.result).amount_microcredits)} 积分 · 流水编号 {str(object(order.result).entry_id)} · 入账后余额 {credits(object(object(order.result).wallet).balance)} 积分</p> :
            <DataView data={order.result} />) : <DataView data={order.result} />)}</section>}
        <section className="rounded-lg border p-4"><h3 className="mb-3 font-semibold">操作时间线</h3>
          <ol className="grid gap-3">{rows(order.history).map((entry, i) => <li key={i} className="border-s-2 ps-3 text-sm">
            <strong>{historyTitles[str(entry.event)] || stateNames[str(entry.event)] || str(entry.event)}</strong> <time className="text-xs text-muted-foreground">{date(entry.at)}</time>
            {entry.title && <div>{str(entry.title)}</div>}{entry.actor && <div>操作人 {str(entry.actor)}</div>}{entry.assignee && <div>{entry.strategy === "round_robin" ? "系统轮流分配给 " : "审核人 "}{str(entry.assignee)}</div>}
            {(entry.reason || entry.message) && <p>{str(entry.reason || entry.message)}</p>}</li>)}</ol>
          {!rows(order.history).length && <p className="text-sm text-muted-foreground">暂无操作记录。</p>}</section>
      </div></section>
    {operation && <OrderAction order={order} operation={operation} initialConclusion={operation === "decide" && (needsChecks || hasIssues) ? earlyConclusion : ""} close={() => setOperation(undefined)} saved={saved} />}</section>;
}

export function WorkOrdersPage({ fixedSource = "", allowedSources }: { fixedSource?: string; allowedSources?: string[] } = {}) {
  const [query, patch] = useQuery();
  return <WorkOrderList query={fixedSource ? { ...query, domain: fixedSource === "publication" ? "review" : fixedSource, source: fixedSource } : query} patch={patch} fixedSource={fixedSource} allowedSources={allowedSources} />;
}
function WorkOrderList({ query, patch, fixedSource, allowedSources }: { fixedSource: string; allowedSources?: string[]; query: Record<string, string>; patch: (next: Record<string, string | undefined>) => void }) {
  const { profile } = useAdmin();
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
  const { page, error, refresh, loading } = useResource(orderPath + "?" + params);
  const items = rows(page?.items);
  const columns: DataColumn<Row>[] = [
    { id: "order", header: "工单", cell: row =>
      <button onClick={() => patch({ record: str(row.id) })} className="text-start font-medium text-primary underline-offset-4 hover:underline">
        <TableText interactive>{titleFor(row)}
        <span className="text-xs font-normal text-muted-foreground"> · {sourceNames[str(row.source)]} · #{str(row.id)}</span></TableText>
      </button> },
    { id: "state", filter: facet("states",stateNames), header: "进度", cell: row => <Badge tone={workflowStatusTone(str(row.state))}>{stateNames[str(row.state)] || str(row.state)}</Badge> },
    { id: "conclusion", filter: facet("conclusions",{undecided:"未决定", ...conclusionNames}), header: "结论", cell: row => <Badge tone={workflowStatusTone(str(row.conclusion))}>{conclusionNames[str(row.conclusion)] || "未决定"}</Badge> },
    { id: "assignee", header: "租户 / 审核人", cell: row => <TableText>
      {str(row.tenant_id)}<span className="text-xs text-muted-foreground"> · {str(row.assignee) || "未分配"}</span>
    </TableText> },
    { id: "created_at", sortable:true, header: "提交时间", cell: row => date(row.created_at) },
    { id: "approved_at", header: "通过时间", cell: row => row.approved_at ? date(row.approved_at) : "-" },
  ];
  const prefs = useTableColumns("business", "work-orders", columns);
  if (selected) return <OrderDetail key={selected} id={selected} close={() => patch({ record: undefined })} changed={refresh} scope={params} selectNext={record => patch({record, queue:"mine", activity_date: undefined})} />;
  return <ListPage
    pagination={page && <ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous}
        hasNext={!!page.next_cursor} onNext={() => paging.next(str(page.next_cursor))}
        count={items.length} total={typeof page.total === "number" ? page.total : undefined} />}
    filters={<ListToolbar actions={!restricted && <Button variant="outline" asChild><Link to="/$module" params={{ module: "workflows" }} search={{ domain: domain || undefined, source: source || undefined, tenant_id: tenant || undefined }}>查看流程配置</Link></Button>} embedded refresh={refresh} loading={loading}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {page?.actor_tenant_id === null && <FilterField label="租户"><input aria-label="租户 ID" placeholder="全部租户" value={tenant} onChange={e=>patch({tenant_id:e.target.value || undefined})}/></FilterField>}
        <FilterField label="队列">
          <SelectControl className={selectClass + " text-foreground"} value={queue} onValueChange={e => patch({ queue: e || undefined, activity_date: ["handled", "reviewed"].includes(e) ? query.activity_date : undefined })}>
            {Object.entries(queueNames).filter(([key]) => key !== "unassigned" || !!page?.can_manage).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </SelectControl>
        </FilterField>
        {["handled", "reviewed"].includes(queue) && <FilterField label="操作日期（北京时间）"><DatePicker label="操作日期（北京时间）" value={query.activity_date || ""} onChange={value => patch({ activity_date: value || undefined })} /></FilterField>}
        {getActiveTarget().version === "v1" && ["handled", "reviewed"].includes(queue) && <p className="basis-full text-sm text-muted-foreground">按本人{query.activity_date ? "在所选北京时间日期内" : ""}的{queue === "reviewed" ? "审核" : "处理"}操作筛选，同一工单只计一次，与工单提交时间无关。</p>}
        <FilterField label="类型">
          <SelectControl className={selectClass + " text-foreground"} value={domain} disabled={!!fixedSource} onValueChange={e => patch({ domain: e || undefined, source: undefined })}>
            <option value="">全部类型</option>{Object.entries(domainNames).filter(([key]) => (!fixedSource || sourceMatchesDomain(fixedSource, key)) && (!allowedSources || allowedSources.some(source => sourceMatchesDomain(source, key)))).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </SelectControl>
        </FilterField>
        <FilterField label="来源">
          <SelectControl className={selectClass + " text-foreground"} value={source} disabled={!!fixedSource} onValueChange={e => patch({ source: e || undefined })}>
            <option value="">全部来源</option>{Object.entries(sourceNames).filter(([key]) => ((!fixedSource || key === fixedSource) && (!allowedSources || allowedSources.includes(key))) && sourceMatchesDomain(key, domain)).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </SelectControl>
        </FilterField>
      </div>
    </ListToolbar>}>
    {fixedSource && <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">旧环境{fixedSource === "report" ? "举报" : fixedSource === "publication" ? "作品投稿" : "创作者申请"}自动进入审核工单；审核决定在旧环境执行，结果待核实时请沿原工单核实。</p>}
    {page && error && <ReadFeedback error={error} refresh={refresh} />}
    {!page ? <ReadFeedback error={error} refresh={refresh} /> :
      <DataTable columnEditor={prefs.editor} sorting={{value:sort,onChange}} className="min-w-[48rem]" rows={items} empty={<ListEmpty title="当前队列没有工单" />} columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={(paging.page - 1) * paging.pageSize} rowKey={row => str(row.id)} />}
  </ListPage>;
}
