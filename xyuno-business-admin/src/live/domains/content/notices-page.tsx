import { useState } from "react";
import { toast } from "sonner";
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
import { Choice } from "../../shared/choice";
import { display } from "../../shared/display";
import { noticeForm, rewardNames, statusNames } from "./notice-forms";
const tone = (status: string) => status === "rejected" ? "danger" as const : status === "pending" ? "warning" as const : "success" as const;
/** System notices: who can be reached, what was sent, and the form that sends one. A reward notice waits for a work order. */
export function NoticesPage() {
  const [tenant, setTenant] = useState(""), [query, setQuery] = useState(""), [applied, setApplied] = useState(""), [sending, setSending] = useState(false);
  const base = "product/notices" + (tenant ? "?tenant_id=" + encodeURIComponent(tenant) : "");
  const { data, error, loading, refresh } = useResourceRead(base);
  const found = useResourceRead(applied ? base + (tenant ? "&" : "?") + "q=" + encodeURIComponent(applied) : "");
  const page = (data ?? {}) as Row, tenants = rows(page.tenants), tiers = rows(page.tiers), history = rows(page.history);
  const current = str(page.tenant_id);
  const prefs = useTableColumns<Row>("business", "notices", [
    { id: "created_at", header: "时间", cell: batch => display(batch.created_at, "created_at") },
    { id: "title", header: "标题", cell: batch => str(batch.title) },
    { id: "reward", header: "奖励", cell: batch => str(batch.label) || rewardNames[str(batch.reward)] || str(batch.reward) },
    { id: "status", header: "状态", cell: batch => <StatusBadge tone={tone(str(batch.status))}>{statusNames[str(batch.status)] ?? str(batch.status)}</StatusBadge> },
    { id: "total", header: "收件人数", align: "end", cell: batch => str(batch.total) },
    { id: "claimed", header: "已领取", align: "end", cell: batch => str(batch.reward) === "none" ? "—" : str(batch.claimed) },
  ]);
  const matches = rows(found.data?.items);
  return <>
    <ListPage label="系统通知"
      filters={<ListToolbar embedded refresh={refresh} loading={loading} actions={<>
        {tenants.length > 0 && <Choice inline label="租户" value={current} onChange={setTenant} options={tenants.map((item): [string, string] => [str(item.id), `${str(item.id)}（${str(item.total)}）`])} />}
        <Button disabled={!data || Number(page.total) < 1} onClick={() => setSending(true)}>发送通知</Button>
      </>} />}>
      <RequestNotification message={error} retained={!!data} onRetry={refresh} />
      {data && <p className="text-sm text-muted-foreground">租户 {current} 当前有 {str(page.total)} 个正常账号可接收通知。带奖励的通知提交后进入「通知发奖」工单，批准后才会发送。</p>}
      <form className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); setApplied(query.trim()); }}>
        <Input aria-label="查找账号" className="w-64" placeholder="按 UID 或昵称查找账号" value={query} onChange={event => setQuery(event.target.value)} />
        <Button type="submit" variant="outline" disabled={!data}>查找</Button>
        {applied && <Button type="button" variant="ghost" onClick={() => { setQuery(""); setApplied(""); }}>清除</Button>}
      </form>
      {applied && <section aria-label="查找结果" className="text-sm">
        {found.error ? <p role="alert">{found.error}</p> : !found.data ? <p role="status">正在查找…</p> : !matches.length ? <p role="status">没有找到匹配的正常账号。</p>
          : <ul className="grid gap-1">{matches.map(item => <li key={str(item.id)}><span className="font-mono">{str(item.id)}</span>{item.name ? <span className="ms-2 text-muted-foreground">{str(item.name)}</span> : null}</li>)}</ul>}
      </section>}
      <DataTable columnEditor={prefs.editor} rowOffset={0} rows={history} rowKey={batch => str(batch.id)}
        loading={!data && loading && <p className="p-8 text-center text-sm text-muted-foreground" role="status">正在加载…</p>}
        empty={error ? null : <p className="p-8 text-center text-sm text-muted-foreground" role="status">还没有发送过通知</p>}
        columns={prefs.visibleColumns} sizing={prefs.sizing} />
    </ListPage>
    {sending && data && <ActionDialog drawer spec={noticeForm({ tenant_id: current, total: Number(page.total), tiers, timed_limit: Number(page.timed_limit) })} onClose={() => setSending(false)}
      onSaved={result => { setSending(false); toast.success(result.status === "pending" ? "已提交审批，批准后才会发送" : "通知已发送"); refresh(); }} />}
  </>;
}
