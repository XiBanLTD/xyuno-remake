import { toast } from "sonner";
import { RequestNotification } from "../../shared/lists/request-notification";
import { useListRead } from '../../infra/list-read';
import { useEffect, useState } from "react";
import { useQuery } from "../../infra/query";
import { defaultTablePageSize, DataTable, DeferredLoading, ListPage, type DataColumn } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { ListState } from "../../shared/lists/list-layout";
import { Input } from "@/components/ui/input";
import { GuardedDialog } from "@/components/shared/dialog";
import { useTableColumns } from "@/lib/table-columns";
import { adminRequest, apiPath, object, rows, str, type Row } from "../../infra/api";
import { ActionDialog } from "../../shared/action-dialog";
import { Choice } from "../../shared/choice";
import { display } from "../../shared/display";
import { announcementSpec, announcementStates, canDeleteAnnouncement, pendingSchedule, type AnnouncementAction } from "./announcements";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ListPagination } from "../../shared/lists/list-pagination";
import { useAdmin } from "../../auth/session";
import { useAdminTarget } from "../../infra/target";

function AnnouncementPreview({ row, heading }: { row: Row; heading: string }) {
  return <section className="grid min-w-0 gap-3 rounded-lg border p-4" aria-label={heading}>
    <h3 className="text-sm font-medium text-muted-foreground">{heading}</h3>
    <h4 className="break-words text-lg font-semibold">{str(row.title)}</h4>
    <p className="whitespace-pre-wrap break-words text-sm">{str(row.content)}</p>
    <p className="text-xs text-muted-foreground">截止时间：{row.expires_at ? display(row.expires_at, "expires_at") : "长期有效"}</p>
  </section>;
}

export function AnnouncementsPage() {
  const { token, profile } = useAdmin();
  const superadmin = profile.role === "superadmin";
  const target = useAdminTarget();
  const [route, patchRoute] = useQuery();
  type AnnouncementQuery = { q: string; status: string; tenant: string; page: number; pageSize: number };
  const query: AnnouncementQuery = { q: route.q || "", status: route.status || "", tenant: route.tenant_id || "",
    page: Math.max(1, Number(route.page) || 1), pageSize: Number(route.limit) || defaultTablePageSize };
  const setQuery = (next: AnnouncementQuery | ((previous: AnnouncementQuery) => AnnouncementQuery)) => {
    const value = typeof next === "function" ? next(query) : next;
    patchRoute({ q: value.q || undefined, status: value.status || undefined, tenant_id: value.tenant || undefined,
      page: value.page > 1 ? String(value.page) : undefined, limit: value.pageSize !== defaultTablePageSize ? String(value.pageSize) : undefined });
  };
  const [tenantSearch, setTenantSearch] = useState(query.tenant);
  const [search, setSearch] = useState(query.q);
  const [refresh, setRefresh] = useState(0);
  const selected = route.record || undefined;
  const setSelected = (id?: string) => patchRoute({ record: id });
  const [detail, setDetail] = useState<Row>();
  const [detailError, setDetailError] = useState("");
  const [detailBusy, setDetailBusy] = useState(false);
  const [action, setAction] = useState<{ kind: AnnouncementAction; row?: Row }>();
  const reload = () => setRefresh(value => value + 1);
  const params = new URLSearchParams({ ...(query.tenant ? { tenant_id: query.tenant } : {}), q: query.q, status: query.status || "all", page: String(query.page), page_size: String(query.pageSize) });
  const { data, loading, error } = useListRead(token, apiPath("product/announcements", params), refresh, target.version === "v1");
  // Status totals share the tenant and search of the list; an unknown total reads as "—".
  const summaryParams = new URLSearchParams({ ...(query.tenant ? { tenant_id: query.tenant } : {}), q: query.q });
  const summary = useListRead(token, apiPath("product/announcements/summary", summaryParams), refresh, target.version === "v1");
  const statusCount = (key: string) => {
    const value = summary.data && !summary.error ? object(summary.data.counts)[key || "all"] : undefined;
    return typeof value === "number" ? value.toLocaleString("zh-CN") : "—";
  };
  useEffect(() => {
    if (data && !loading && !rows(data.items).length && query.page > 1) {
      setQuery(previous => ({ ...previous, page: Math.max(1, Math.ceil(Number(data.total) / previous.pageSize)) }));
    }
  }, [data, loading, query.page]);
  useEffect(() => {
    if (!selected || target.version !== "v1") return;
    let current = true;
    setDetail(undefined); setDetailError(""); setDetailBusy(true);
    void adminRequest(token, "product/announcements/" + encodeURIComponent(selected)).then(result => { if (current) setDetail(result); })
      .catch(failure => { if (current) setDetailError((failure as Error).message); })
      .finally(() => { if (current) setDetailBusy(false); });
    return () => { current = false; };
  }, [token, target.id, target.version, selected, refresh]);
  const columns: DataColumn<Row>[] = [
    { id: "title", header: "公告标题", cell: row => <Button variant="link" className="h-auto max-w-full justify-start whitespace-normal break-words p-0 text-start" onClick={() => { setDetail(undefined); setDetailError(""); setSelected(str(row.id)); }}>{str(row.title)}</Button> },
    { id: "status", header: "状态", cell: row => <div className="grid gap-1"><span>{announcementStates[str(row.status)] || str(row.status)}</span>{row.draft_changed === true && <span className="text-xs text-muted-foreground">有未发布修改</span>}
      {pendingSchedule(row) && <span className="text-xs text-info">定时 {display(pendingSchedule(row)!.publish_at, "publish_at")}</span>}
      {object(row.schedule).state === "failed" && <span className="text-xs text-destructive" title={str(object(row.schedule).error)}>定时发布未执行</span>}</div> },
    { id: "tenant_id", header: "租户范围", cell: row => str(row.tenant_id) },
    { id: "expires_at", header: "线上截止时间", cell: row => { const published = object(row.published); return row.published ? published.expires_at ? display(published.expires_at, "expires_at") : "长期有效" : "尚未发布"; } },
    { id: "updated_at", header: "更新时间", cell: row => display(row.updated_at, "updated_at") },
    { id: "actions", header: "操作", fixed: true, cell: row => <Button size="sm" variant="outline" onClick={() => { setDetail(undefined); setDetailError(""); setSelected(str(row.id)); }}>详情与操作</Button> },
  ];
  const table = useTableColumns("business", "announcements", columns);
  const items = rows(data?.items);
  const allowed = data?.can_write === true && !loading && !error;
  const openAction = (kind: AnnouncementAction) => { if (detail) { setSelected(undefined); setAction({ kind, row: detail }); } };
  if (target.version !== "v1") return <ListPage label="公告管理"><p>当前版本不支持公告管理。</p></ListPage>;
  return <>
    <ListPage label="公告管理"
      filters={<ListToolbar actions={<Button disabled={!allowed || loading || !!error} onClick={() => setAction({ kind: "create" })}>新建公告</Button>} embedded refresh={reload} loading={loading}>
        <Choice inline label="状态" value={query.status} options={[["", "全部状态"], ...Object.entries(announcementStates)].map(([value, name]) => [value, name + " · " + statusCount(value)] as [string, string])} onChange={status => setQuery({ ...query, status, page: 1 })} />
        <form className="flex max-w-full flex-wrap items-center gap-2" role="search" onSubmit={event => { event.preventDefault(); setQuery({ ...query, q: search.trim(), tenant: tenantSearch.trim(), page: 1 }); }}>
          <Input aria-label="搜索公告" placeholder="搜索公告标题或正文" className="w-56 max-w-full" value={search} onChange={event => setSearch(event.target.value)} />
          {superadmin && <Input aria-label="筛选租户 ID" placeholder="全部租户（可填写 ID）" className="w-48" value={tenantSearch} onChange={event => setTenantSearch(event.target.value)} />}
          <Button size="sm" variant="outline">查询</Button>
        </form>
      </ListToolbar>}
      pagination={data && <ListPagination page={query.page} pageSize={query.pageSize} count={items.length} total={Number(data.total)} loading={loading}
        hasPrevious={query.page > 1} hasNext={query.page * query.pageSize < Number(data.total)} lastVisitedPage={Math.max(1, Math.ceil(Number(data.total) / query.pageSize))}
        onPageChange={page => setQuery({ ...query, page })} onPrevious={() => setQuery({ ...query, page: query.page - 1 })} onNext={() => setQuery({ ...query, page: query.page + 1 })} onPageSizeChange={pageSize => setQuery({ ...query, pageSize, page: 1 })} />}>
      {data && <p className="text-sm text-muted-foreground">租户范围：{data.tenant_id ? str(data.tenant_id) : query.tenant || "全部租户（创建时指定目标租户）"}{data.can_write !== true && " · 当前身份仅可查看公告"}</p>}
      <RequestNotification message={error} retained={!!data} onRetry={reload}/>
      {!data && loading && <DeferredLoading><p role="status">正在读取公告…</p></DeferredLoading>}
      {data && <DataTable columns={table.visibleColumns} sizing={table.sizing} columnEditor={table.editor} rows={items} rowKey={row => str(row.id)} rowOffset={(query.page - 1) * query.pageSize}
        tableLabel="公告列表" empty={<ListState title={query.q || query.status || query.tenant ? "没有符合条件的公告" : "暂无公告"} description={query.q || query.status || query.tenant ? "请调整筛选条件后重试。" : "可新建草稿后发布。"}
          action={(query.q || query.status || query.tenant) && <Button type="button" variant="outline" onClick={() => { setSearch(""); setTenantSearch(""); setQuery({ ...query, q: "", status: "", tenant: "", page: 1 }); }}>清除筛选</Button>} />} />}
    </ListPage>
    {selected && <GuardedDialog wide title="公告详情与预览" onClose={() => setSelected(undefined)} footer={detail && allowed && !detailError ? <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => openAction("edit")}>编辑草稿</Button>
      <Button disabled={detail.status === "published" && detail.draft_changed !== true} onClick={() => openAction("publish")}>{detail.published ? "发布更新" : "发布"}</Button>
      {detail.status === "published" && <Button variant="outline" onClick={() => openAction("offline")}>下线</Button>}
      {pendingSchedule(detail) ? <Button variant="outline" onClick={() => openAction("unschedule")}>取消定时</Button>
        : (detail.status !== "published" || detail.draft_changed === true) && <Button variant="outline" onClick={() => openAction("schedule")}>定时发布</Button>}
      {canDeleteAnnouncement(detail) && <Button variant="destructive" onClick={() => openAction("delete")}>删除草稿</Button>}
    </div> : undefined}>
      {detailBusy && <p role="status">正在读取详情…</p>}
      {detailError && <p role="alert">{detailError} <Button variant="outline" onClick={reload}>重新读取</Button></p>}
      {detail && <div className="grid gap-4 text-sm">
        <p>租户范围：{str(detail.tenant_id)} · {announcementStates[str(detail.status)]} · 版本 {str(detail.revision)}</p>
        <AnnouncementPreview row={detail} heading="当前草稿预览" />
        {detail.published ? <AnnouncementPreview row={object(detail.published)} heading={detail.status === "published" ? "当前线上版本" : "最近发布版本（当前不可见）"} /> : <p>此公告从未发布。</p>}
        {detail.draft_changed === true && <p>草稿有未发布修改；保存草稿后需另行发布才会影响线上版本。</p>}
        {pendingSchedule(detail) && <p className="rounded-md border border-info/40 bg-info/5 p-3">将于 {display(pendingSchedule(detail)!.publish_at, "publish_at")} 定时发布当前草稿（每分钟检查一次，可能有约 1 分钟延迟）。</p>}
        {object(detail.schedule).state === "failed" && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3">定时发布未执行：{str(object(detail.schedule).error) || "原因未知"}。如需发布，请重新排期或立即发布。</p>}
        {object(detail.schedule).state === "done" && <p className="text-muted-foreground">最近一次定时发布：计划 {display(object(detail.schedule).publish_at, "publish_at")}，实际 {display(object(detail.schedule).published_at, "published_at")}。</p>}
      </div>}
    </GuardedDialog>}
    {action && <ActionDialog spec={announcementSpec(action.kind, action.row, { superadmin, tenant: query.tenant })} onClose={() => setAction(undefined)} onSaved={() => {
      setAction(undefined); toast.success(({ create: "公告草稿已创建。", edit: "草稿已保存，线上版本保持不变。", publish: "公告已发布。", offline: "公告已下线。", delete: "公告草稿已删除。", schedule: "已设置定时发布。", unschedule: "已取消定时发布。" })[action.kind]); reload();
    }}>
      {action.row && <p className="text-sm">租户范围：{str(action.row.tenant_id)}（创建后不可更改）</p>}
      {!action.row && !superadmin && <p className="text-sm">租户范围：{str(data?.tenant_id || profile.tenant_id)}</p>}
      {action.row && !["edit", "schedule", "unschedule"].includes(action.kind) && <div className="grid gap-3 text-sm"><p>租户范围：{str(action.row.tenant_id)}</p><AnnouncementPreview row={action.kind === "offline" ? object(action.row.published) : action.row} heading={action.kind === "offline" ? "即将下线的线上版本" : "公告草稿"} /></div>}
    </ActionDialog>}
  </>;
}
