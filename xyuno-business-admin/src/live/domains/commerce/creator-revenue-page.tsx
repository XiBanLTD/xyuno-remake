import { useState } from "react";
import { toast } from "sonner";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { DataTable, ListPage } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTableColumns } from "@/lib/table-columns";
import { useResourceRead } from "../../infra/resource";
import { rows, str, type Row } from "../../infra/api";
import { RequestNotification } from "../../shared/lists/request-notification";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ActionDialog } from "../../shared/action-dialog";
import { display } from "../../shared/display";
import type { FormSpec } from "../../shared/forms/model";
import { pointsText, retryForm, reverseForm, ruleForm } from "./creator-revenue-forms";
const adjustmentNames: Record<string, string> = { retry: "补结整日", reverse: "冲正" };
const statusNames: Record<string, string> = { pending: "待审批", approved: "已批准并执行", rejected: "已驳回" };
const tone = (status: string) => status === "rejected" ? "danger" as const : status === "pending" ? "warning" as const : "success" as const;
const loading = (text: string) => <p className="p-8 text-center text-sm text-muted-foreground" role="status">{text}</p>;
/**
 * Creator revenue: the rule in force, one day per author and work, the latest batches and the corrections asked for. Only the rule is
 * published here; settling a day again and reversing part of one are requests that wait for a work order.
 */
export function CreatorRevenuePage() {
  const [day, setDay] = useState(""), [query, setQuery] = useState(""), [applied, setApplied] = useState(""), [page, setPage] = useState(1);
  const path = "product/creator-revenue?" + new URLSearchParams({ ...(day ? { day } : {}), ...(applied ? { q: applied } : {}), page: String(page) });
  const { data, error, loading: reading, refresh } = useResourceRead(path);
  const [dialog, setDialog] = useState<FormSpec>();
  const view = (data ?? {}) as Row, rules = rows(view.rules), batches = rows(view.batches), adjustments = rows(view.adjustments), items = rows(view.items);
  const active = rules.find(rule => rule.active === true), latest = rules[0];
  const settled = !!view.settled_at, pages = Math.max(1, Math.ceil(Number(view.total ?? 0) / 30));
  const prefs = useTableColumns<Row>("business", "creator-revenue-days", [
    { id: "author", header: "作者", cell: item => <>{str(item.author) || "—"}<span className="ms-2 font-mono text-xs text-muted-foreground">{str(item.author_id)}</span></> },
    { id: "publication", header: "作品", cell: item => <>{str(item.title)}<span className="ms-2 font-mono text-xs text-muted-foreground">{str(item.publication_id)}</span></> },
    { id: "micros", header: "核销电量（点）", align: "end", cell: item => pointsText(item.micros) },
    { id: "reversed", header: "已冲正（点）", align: "end", cell: item => pointsText(item.reversed) },
    ...(view.can_reconcile && settled ? [{ id: "actions", header: "操作", cell: (item: Row) => <Button variant="outline" size="sm" onClick={() => setDialog(reverseForm(view, item))}>申请冲正</Button> }] : []),
  ]);
  const batchPrefs = useTableColumns<Row>("business", "creator-revenue-batches", [
    { id: "day", header: "结算日", cell: batch => str(batch.day) },
    { id: "version", header: "规则版本", align: "end", cell: batch => str(batch.version) },
    { id: "settled_at", header: "结算时间", cell: batch => display(batch.settled_at, "created_at") },
    { id: "issued", header: "发放电池包", align: "end", cell: batch => str(batch.issued) },
    { id: "unassigned", header: "未归属扣费", align: "end", cell: batch => batch.unassigned == null ? "—" : str(batch.unassigned) },
  ]);
  const adjustmentPrefs = useTableColumns<Row>("business", "creator-revenue-adjustments", [
    { id: "created_at", header: "申请时间", cell: item => display(item.created_at, "created_at") },
    { id: "kind", header: "类型", cell: item => adjustmentNames[str(item.kind)] ?? str(item.kind) },
    { id: "day", header: "结算日", cell: item => str(item.day) },
    { id: "target", header: "对象", cell: item => item.kind === "reverse" ? `${str((item.evidence as Row | undefined)?.title)}（作者 ${str(item.author_id)}）` : "该日全部作者" },
    { id: "amount", header: "冲正额（点）", align: "end", cell: item => item.kind === "reverse" ? `${pointsText((item.evidence as Row | undefined)?.previous)} → ${pointsText((item.evidence as Row | undefined)?.target)}` : "—" },
    { id: "status", header: "状态", cell: item => <StatusBadge tone={tone(str(item.status))}>{statusNames[str(item.status)] ?? str(item.status)}</StatusBadge> },
    { id: "reason", header: "原因", cell: item => str((item.evidence as Row | undefined)?.reason) || "—" },
    { id: "applicant", header: "申请人", cell: item => str(item.account_id) },
  ]);
  return <>
    <ListPage label="创作者分成"
      filters={<ListToolbar embedded refresh={refresh} loading={reading} actions={<>
        <DatePicker label="结算日期（北京时间）" value={day || str(view.day)} onChange={value => { setDay(value); setPage(1); }} />
        <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); setApplied(query.trim()); setPage(1); }}>
          <Input aria-label="按作者或作品查找" className="w-56" placeholder="按作者、作品查找" value={query} onChange={event => setQuery(event.target.value)} />
          <Button type="submit" variant="outline" disabled={!data}>查找</Button>
          {applied && <Button type="button" variant="ghost" onClick={() => { setQuery(""); setApplied(""); setPage(1); }}>清除</Button>}
        </form>
        {view.can_configure === true && <Button variant="outline" disabled={!data} onClick={() => setDialog(retryForm(view))}>申请补结</Button>}
        {view.can_configure === true && <Button disabled={!latest} onClick={() => setDialog(ruleForm(latest))}>发布分成规则</Button>}
      </>} />}>
      <RequestNotification message={error} retained={!!data} onRetry={refresh} />
      {data && <p className="text-sm text-muted-foreground">
        {active ? (active.enabled ? `当前规则 v${str(active.version)}：分成比例 ${Number(active.rate)}%，电池包系数 ${Number(active.factor)}，次日 ${str(active.settle_time)} 结算。` : `当前规则 v${str(active.version)}：分成已暂停。`) : "还没有生效的规则。"}
        {latest && latest.active !== true ? ` 新规则 v${str(latest.version)} 将于 ${str(latest.effective_day)} 生效。` : ""}
        {" "}电池包不可领取、兑换或提现，只在创作者中心展示。补结与冲正申请批准后才会执行。
      </p>}
      {data && <p className="text-sm" role="status">
        {str(view.day)}：{settled ? `已于 ${display(view.settled_at, "created_at")} 结算，规则 v${str(view.day_version)}，发放 ${str(view.issued ?? 0)} 个电池包。` : `尚未结算，按当前账本预估 ${str(view.estimated ?? 0)} 个电池包（规则 v${str(view.day_version)}）。`}
        {view.valuation != null ? ` 按单位成本估值 ¥${str(view.valuation)}。` : ""}
      </p>}
      <DataTable columnEditor={prefs.editor} rowOffset={(page - 1) * 30} rows={items} rowKey={item => str(item.author_id) + ":" + str(item.publication_id)}
        loading={!data && reading && loading("正在加载…")}
        empty={error ? null : loading(applied ? "没有匹配的作者或作品" : "该日没有可分成的消费")}
        columns={prefs.visibleColumns} sizing={prefs.sizing} />
      {data && pages > 1 && <div className="flex items-center justify-end gap-2 text-sm">
        <span className="text-muted-foreground">共 {str(view.total)} 条，第 {page} / {pages} 页</span>
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
        <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</Button>
      </div>}
      <section aria-label="最近批次" className="grid gap-2">
        <h2 className="text-sm font-semibold">最近结算批次</h2>
        <DataTable columnEditor={batchPrefs.editor} rowOffset={0} rows={batches} rowKey={batch => str(batch.day)} loading={!data && reading && loading("正在加载…")}
          empty={error ? null : loading("还没有结算批次")} columns={batchPrefs.visibleColumns} sizing={batchPrefs.sizing} />
      </section>
      <section aria-label="补结与冲正申请" className="grid gap-2">
        <h2 className="text-sm font-semibold">补结与冲正申请</h2>
        <DataTable columnEditor={adjustmentPrefs.editor} rowOffset={0} rows={adjustments} rowKey={item => str(item.id)} loading={!data && reading && loading("正在加载…")}
          empty={error ? null : loading("还没有申请")} columns={adjustmentPrefs.visibleColumns} sizing={adjustmentPrefs.sizing} />
      </section>
    </ListPage>
    {dialog && <ActionDialog drawer={dialog.fields.length > 1} spec={dialog} onClose={() => setDialog(undefined)}
      onSaved={result => { setDialog(undefined); toast.success(result.status === "pending" ? "已提交审批，批准后才会执行" : "已发布，次日生效"); refresh(); }} />}
  </>;
}
