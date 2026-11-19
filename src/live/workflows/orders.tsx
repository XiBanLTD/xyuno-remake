import { useState } from "react";
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { object, rows, str, type Row } from "../api";
import { DataView } from "../components";
import { ListEmpty, ListPageHeader, ListPanel, listTable } from "../list-layout";
import { OrderChecklist } from "./checklist";
import { Evidence } from "./evidence";
import { useQuery } from "../pages";
import { OrderAction, type Operation } from "./decision";
import { actionNames, conclusionNames, date, Paging, ReadFeedback, selectClass, sourceNames, stateNames, strings, useCommand, useResource } from "./shared";

const orderPath = "product/work-orders";
const queueNames = { "": "全部工单", available: "待领取", mine: "我的待办", unassigned: "待分配", exception: "执行异常", completed: "已完成" };
function titleFor(order: Row) {
  return str(order.display_title).trim() || sourceNames[str(order.source)] || "审核工单";
}
const historyTitles: Record<string, string> = { received: "接收案卷", created: "创建工单", assigned: "分配审核人员", claim: "领取工单", assign: "转派工单", decide: "提交审核决定", transferred: "转派工单",
  check: "确认检查项", decided: "提交审核决定", executing: "开始执行", completed: "执行完成", unknown: "结果待核实", failed: "执行失败", superseded: "本轮失效", configured: "绑定流程版本" };

function OrderDetail({ id, close, changed }: { id: string; close: () => void; changed: () => void }) {
  const { page: order, error, refresh } = useResource(orderPath + "/" + encodeURIComponent(id));
  const [operation, setOperation] = useState<Operation>();
  const checkCommand = useCommand(() => refresh());
  if (!order) return <><Button variant="outline" className="self-start" onClick={close}>返回工单列表</Button><ReadFeedback error={error} refresh={refresh} /></>;
  const config = object(order.config), state = str(order.state), actor = str(order.actor_id), assignee = str(order.assignee);
  const own = !!actor && assignee === actor, reviewers = strings(config.reviewers);
  const saved = () => { setOperation(undefined); refresh(); changed(); };
  return <><ListPageHeader title={titleFor(order)} description={(sourceNames[str(order.source)] || "工单") + " · " + id}
    actions={<><Button variant="outline" onClick={close}>返回工单列表</Button><Button variant="outline" onClick={refresh}>刷新详情</Button></>} />
    <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.58fr)]">
      <div className="grid min-w-0 content-start gap-4"><OrderChecklist order={order} command={checkCommand} canConfirm={state === "assigned" && own} /><Evidence order={order} /></div>
      <div className="grid content-start gap-4">
        <section className="rounded-lg border bg-card p-4"><div className="mb-3 flex items-center justify-between"><h2 className="font-semibold">工单处理</h2><Badge>{stateNames[state] || state}</Badge></div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:break-all">
            <dt>流程</dt><dd>{str(config.name) || "等待匹配"}{Number(order.version) > 0 && " · v" + str(order.version)}</dd>
            <dt>当前审核人</dt><dd>{assignee || "未分配"}</dd><dt>租户</dt><dd>{str(order.tenant_id)}</dd><dt>提交用户</dt><dd>{str(order.account_id)}</dd>
            <dt>业务对象</dt><dd>{str(order.case_id)}</dd><dt>提交轮次</dt><dd>{str(order.attempt_id)}</dd><dt>提交时间</dt><dd>{date(order.created_at)}</dd>
            <dt>审核结论</dt><dd>{conclusionNames[str(order.conclusion)] || "未决定"}</dd>
            {order.reason && <><dt>审核原因</dt><dd>{str(order.reason)}</dd></>}
            {order.action && <><dt>执行动作</dt><dd>{actionNames[str(order.action)] || str(order.action)}</dd></>}
          </dl>
          {state === "unconfigured" && <p className="mt-3 text-sm">此工单尚未匹配已发布流程。</p>}
          {state === "insufficient" && <p className="mt-3 text-sm">材料不足，暂不能提交审核。</p>}
          {state === "unknown" && <p role="status" className="mt-3 text-sm">审核决定已保存，动作结果待核实。</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            {state === "available" && reviewers.includes(actor) && <Button onClick={() => setOperation("claim")}>领取工单</Button>}
            {state === "assigned" && own && <Button disabled={checkCommand.locked} onClick={() => setOperation("decide")}>审核处理</Button>}
            {["available", "assigned"].includes(state) && !!order.can_manage && <Button variant="outline" disabled={checkCommand.locked} onClick={() => setOperation("assign")}>转派工单</Button>}
            {["unknown", "failed", "executing"].includes(state) && (own || !!order.can_manage) && <Button onClick={() => setOperation("reconcile")}>核实执行结果</Button>}
          </div>
        </section>
        {(order.result != null || !!order.error) && <section className="rounded-lg border p-4"><h3 className="mb-2 font-semibold">执行回执</h3>
          {order.error != null && <DataView data={order.error} />}{order.result != null && <DataView data={order.result} />}</section>}
        <section className="rounded-lg border p-4"><h3 className="mb-3 font-semibold">操作时间线</h3>
          <ol className="grid gap-3">{rows(order.history).map((entry, i) => <li key={i} className="border-s-2 ps-3 text-sm">
            <strong>{historyTitles[str(entry.event)] || stateNames[str(entry.event)] || str(entry.event)}</strong> <time className="text-xs text-muted-foreground">{date(entry.at)}</time>
            {entry.title && <div>{str(entry.title)}</div>}{entry.actor && <div>操作人 {str(entry.actor)}</div>}{entry.assignee && <div>审核人 {str(entry.assignee)}</div>}
            {(entry.reason || entry.message) && <p>{str(entry.reason || entry.message)}</p>}</li>)}</ol>
          {!rows(order.history).length && <p className="text-sm text-muted-foreground">暂无操作记录。</p>}</section>
      </div></section>
    {operation && <OrderAction order={order} operation={operation} close={() => setOperation(undefined)} saved={saved} />}</>;
}

export function WorkOrdersPage() {
  const [query, patch] = useQuery();
  const domain = query.domain || "", queue = query.queue || "", selected = query.record || "";
  const [cursors, setCursors] = useState([""]);
  const params = new URLSearchParams({ cursor: cursors.at(-1)!, limit: "25" });
  if (domain) params.set("domain", domain);
  if (queue) params.set("queue", queue);
  const { page, error, refresh } = useResource(orderPath + "?" + params);
  if (selected) return <OrderDetail key={selected} id={selected} close={() => patch({ record: undefined })} changed={refresh} />;
  const items = rows(page?.items);
  return <><ListPageHeader title="审核工单" actions={<Button variant="outline" onClick={refresh}>刷新</Button>} />
    <ListPanel><div className="flex flex-wrap gap-4 text-sm">
      <label className="flex items-center gap-2">类型<select className={selectClass} value={domain} onChange={e => { patch({ domain: e.target.value || undefined }); setCursors([""]); }}>
        <option value="">全部类型</option><option value="review">内容审核</option><option value="report">举报处理</option></select></label>
      <label className="flex items-center gap-2">队列<select className={selectClass} value={queue} onChange={e => { patch({ queue: e.target.value || undefined }); setCursors([""]); }}>
        {Object.entries(queueNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
    </div>{!page ? <ReadFeedback error={error} refresh={refresh} /> : <>
      {!items.length ? <ListEmpty title="当前队列没有工单" /> : <div className={listTable}><Table><TableHeader><TableRow>
        {["工单", "进度", "结论", "租户 / 审核人", "提交时间"].map(col => <TableHead key={col}>{col}</TableHead>)}</TableRow></TableHeader><TableBody>
        {items.map(row => <TableRow key={str(row.id)}><TableCell><button onClick={() => patch({ record: str(row.id) })} className="text-start font-medium text-primary underline-offset-4 hover:underline">
          <span className="line-clamp-2 max-w-80 whitespace-normal break-words" title={titleFor(row)}>{titleFor(row)}</span>
          <span className="block text-xs font-normal text-muted-foreground" title={"工单编号 " + str(row.id)}>{sourceNames[str(row.source)]} · #{str(row.id).slice(0, 8)}</span></button></TableCell>
          <TableCell><Badge>{stateNames[str(row.state)] || str(row.state)}</Badge></TableCell><TableCell>{conclusionNames[str(row.conclusion)] || "未决定"}</TableCell>
          <TableCell>{str(row.tenant_id)}<span className="block text-xs text-muted-foreground">{str(row.assignee) || "未分配"}</span></TableCell>
          <TableCell>{date(row.created_at)}</TableCell></TableRow>)}</TableBody></Table></div>}
      <Paging count={items.length} cursors={cursors} set={setCursors} next={page.next_cursor} /></>}</ListPanel></>;
}
