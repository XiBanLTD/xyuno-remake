import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { WorkloadPage } from "../../domains/workload/page";
import { sharedLegacyOperationModules } from "./shared-operations";
import { useRouterState, useNavigate } from "@tanstack/react-router";
import { DataTable, DeferredLoading, FilterField, ListPage, SelectControl, type DataColumn } from "@xinyuzhou/admin-ui";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ListPagination } from "../../shared/lists/list-pagination";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RightDrawer } from "@/components/shared/right-drawer";
import { useTableColumns } from "@/lib/table-columns";
import { DataView } from "../../shared/data-view";
import { title } from "../../shared/display";
import { adminRequest, object, str, type Row } from "../../infra/api";
import { useAdmin } from "../../auth/session";
import { useAdminTarget } from "../../infra/target";
import { LegacyCreatorOrders, LegacyCreatorWorkflows, LegacyReportOrders, LegacyWorkOrders } from "./workflows";
import { TicketConversation, type ConversationState } from "../../domains/support/ticket-conversation";
import { useTicketEvents, TicketRealtimeStatus } from "../../domains/support/ticket-events";
import { LegacyWriteActions } from "./legacy-write-actions";
import { legacyCanAccess, legacyDashboardViews, legacyDetailModules, legacyDisplayData, legacyHome, legacyListModules, legacyModules, legacyPage, legacyResourcePath, legacySearchModules, legacyStatusLabels, legacyStatusModules, mapLegacyAccount } from "./legacy-product";

/** Keep the remake shell; adapt old data before any v1 page/workflow mounts. */
export function LegacyReadonlyApp({ children }: { children: ReactNode }) {
  const target = useAdminTarget();
  const path = useRouterState({ select: state => state.location.pathname });
  const { profile } = useAdmin();
  const module = path.split("/")[1];
  const shared = (sharedLegacyOperationModules.has(module) || module === "messages") && legacyCanAccess(profile, module);
  return target.version === "v0" && path !== "/sign-out" && !shared ? <LegacyRoute /> : children;
}
function LegacyRoute() {
  const { profile } = useAdmin();
  const path = useRouterState({ select: state => state.location.pathname });
  const navigate = useNavigate();
  const module = path.split("/")[1] || legacyHome(profile);
  const supported = legacyModules.find(item => item.id === module);
  useEffect(() => {
    if (path === "/") void navigate({ to: "/$module", params: { module: legacyHome(profile) }, search: {}, replace: true });
  }, [path, profile, navigate]);
  if (!supported || !legacyCanAccess(profile, module)) return <ListPage label={supported?.title || "该版本不支持"}>
    <p className="text-sm text-muted-foreground">当前身份无法访问此入口。创作者审核通过现有审核工单处理。</p>
    <Button variant="outline" onClick={() => void navigate({ to: "/$module", params: { module: legacyHome(profile) }, search: {} })}>返回可访问首页</Button>
  </ListPage>;
  if (module === "workload") return <WorkloadPage allowedSources={["creator", "report"]} />;
  if (module === "creators") return <LegacyCreatorOrders />;
  if (module === "reports") return <LegacyReportOrders />;
  if (module === "work-orders") return <LegacyWorkOrders />;
  if (module === "workflows") return <LegacyCreatorWorkflows />;
  return <LegacyReadonlyPage key={module} module={module} title={supported.title} />;
}
const statusOptions: Record<string, [string, string][]> = {
  creators: [["pending", "待审核"], ["approved", "已通过"], ["rejected", "已驳回"]],
  reports: [["open", "待处理"], ["resolved", "已处理"]],
  participations: [["pending", "待审核"], ["approved", "已通过"], ["rejected", "已驳回"]],
  earnings: [["pending", "待结算"], ["settled", "已结算"], ["cancelled", "已取消"]],
  withdrawals: [["pending", "待审核"], ["completed", "已完成（沙箱）"], ["rejected", "已驳回"]],
  accounts: [["active", "内测中"], ["suspended", "已停用"], ["deactivated", "已注销"]],
  publications: [["published", "已发布"], ["withdrawn", "已下架"]],
  reviews: [["pending", "待审核"], ["approved", "已通过"], ["rejected", "已驳回"]],
};
function LegacyReadonlyPage({ module, title: pageTitle }: { module: string; title: string }) {
  const { token, profile } = useAdmin();
  const target = useAdminTarget();
  const [query, setQuery] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [cursors, setCursors] = useState([""]);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);
  const [data, setData] = useState<Row>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const realtime = useTicketEvents(module === "tickets", () => setRefresh(value => value + 1));
  const [selected, setSelected] = useState<Row>();
  const [detail, setDetail] = useState<Row>();
  const [detailError, setDetailError] = useState("");
  const [detailBusy, setDetailBusy] = useState(false);
  const [before, setBefore] = useState("");
  const [conversationState, setConversationState] = useState<ConversationState>({ dirty: false, busy: false });
  const unsupported = module === "cdk";
  const awaitingQuery = module === "billing" && !query.account_id;
  const cursor = cursors[page];
  const isList = legacyListModules.has(module);
  useEffect(() => {
    if (unsupported || awaitingQuery) return;
    let disposed = false;
    setBusy(true); setError("");
    void adminRequest(token, legacyResourcePath(module, { ...query, limit: String(pageSize) }, cursor)).then(result => {
      if (isList) legacyPage(result);
      if (!disposed) setData(result);
    }).catch(failure => { if (!disposed) setError(failure instanceof Error ? failure.message : "读取失败。"); })
      .finally(() => { if (!disposed) setBusy(false); });
    return () => { disposed = true; };
  }, [token, target.id, module, query, cursor, pageSize, refresh, isList, unsupported, awaitingQuery]);
  useEffect(() => {
    if (!selected) return;
    if (!legacyDetailModules.has(module)) { setDetail(selected); return; }
    let disposed = false;
    setDetailBusy(true); setDetailError(""); setDetail(undefined);
    void adminRequest(token, legacyResourcePath(module, query, "", str(selected.id), before)).then(result => { if (!disposed) setDetail(result); })
      .catch(failure => { if (!disposed) setDetailError(failure instanceof Error ? failure.message : "读取详情失败。"); })
      .finally(() => { if (!disposed) setDetailBusy(false); });
    return () => { disposed = true; };
  }, [token, target.id, selected, module, query, before]);
  const listed = data && isList ? legacyPage(data) : undefined;
  function apply(event: FormEvent) {
    event.preventDefault(); setData(undefined); setQuery({ ...draft }); setPage(0); setCursors([""]); setSelected(undefined); setDetail(undefined);
  }
  function open(row: Row) { setBefore(""); setDetail(undefined); setDetailError(""); setSelected(row); }
  function cell(row: Row, key: string) {
    if (module === "accounts") {
      const account = mapLegacyAccount(row);
      if (key === "name") return account.name || "未提供";
      if (key === "status") return ({ active: "内测中", suspended: "已停用", deactivated: "已注销" }[account.status] || account.status || "未提供");
      if (key === "online") return account.onlineMinutes || "未提供";
      if (key === "xiaohongshu_id") return account.xiaohongshuId || "未填写";
    }
    if (key === "name") return title(row) || "未提供";
    if (key === "status" && typeof row.enabled === "boolean") return row.enabled ? "已启用" : "已停用";
    if (key === "status") { const status = str(row.status || row.state || row.review_status); return statusOptions[module]?.find(([value]) => value === status)?.[1] || legacyStatusLabels[status] || status || "未提供"; }
    return str(row[key]) || "未提供";
  }
  const fields = module === "accounts" ? [["name", "账号昵称"], ["id", "账号 ID"], ["status", "状态"], ["xiaohongshu_id", "小红书号"], ["online", "累计在线分钟"], ["last_active_at", "最近活跃"]]
    : module === "registration-invites" ? [["code", "邀请码"], ["status", "状态"], ["used_by", "使用人"], ["used_at", "使用时间"]]
    : [["name", "名称／主题"], ["id", "记录 ID"], ["status", "状态"], ["account_name", "账号昵称"], ["created_at", "创建时间"]];
  const columns: DataColumn<Row>[] = fields.map(([key, header]) => ({ id: key, header, cell: row => cell(row, key) }));
  if (module === "tickets") columns[0] = { id: "name", header: "主题", cell: row => <Button variant="link" className="h-auto p-0" onClick={() => open(row)}>{title(row) || "查看对话"}</Button> };
  columns.push({ id: "detail", header: "详情", cell: row => <Button variant="ghost" size="sm" onClick={() => open(row)}>{module === "tickets" ? "查看对话" : "查看"}</Button> });
  if (module === "tickets") columns.splice(3, 0, { id: "is_read", header: "阅读状态", cell: row => row.is_read ? "已读" : "未读" });
  const prefs = useTableColumns("business", `legacy:${target.id}:${module}`, columns);
  const filters = !unsupported && <form className="flex flex-wrap items-end gap-3" onSubmit={apply}>
    {legacySearchModules.has(module) && <FilterField label="搜索"><Input id="legacy-q" value={draft.q || ""} onChange={event => setDraft({ ...draft, q: event.target.value })} placeholder="名称或 ID" /></FilterField>}
    {legacyStatusModules.has(module) && <FilterField label="状态">
      {<SelectControl id="legacy-status" value={draft.status || ""} onValueChange={value => setDraft({ ...draft, status: value })} ><option value="">全部</option>{statusOptions[module].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</SelectControl>}
    </FilterField>}
    {module === "billing" && <FilterField label="旧环境账号 ID"><Input id="legacy-account" required value={draft.account_id || ""} onChange={event => setDraft({ ...draft, account_id: event.target.value })} /></FilterField>}
    {module === "invite-policy" && <FilterField label="租户"><Input id="legacy-tenant" value={draft.tenant_id || ""} onChange={event => setDraft({ ...draft, tenant_id: event.target.value })} placeholder="留空使用当前范围" /></FilterField>}
    {module === "dashboard" && <>
      <FilterField label="视图"><SelectControl id="legacy-view" value={draft.view || "overview"} onValueChange={value => setDraft({ ...draft, view: value })} >{legacyDashboardViews.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</SelectControl></FilterField>
      <FilterField label="时间范围"><SelectControl id="legacy-range" value={draft.range || "24h"} onValueChange={value => setDraft({ ...draft, range: value })} >{[["24h", "24 小时"], ["3d", "3 天"], ["7d", "7 天"], ["15d", "15 天"], ["30d", "30 天"], ["90d", "90 天"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</SelectControl></FilterField>
    </>}
    <Button variant="outline" disabled={busy}>{busy ? "正在查询…" : "查询"}</Button>
  </form>;
  return <>
    <ListPage label={pageTitle}
      filters={!unsupported && <ListToolbar embedded refresh={() => setRefresh(value => value + 1)} loading={busy || awaitingQuery}>{filters}</ListToolbar>}
      pagination={listed && <ListPagination page={page + 1} pageSize={pageSize} total={listed.total} count={listed.items.length}
        loading={busy} hasPrevious={page > 0} hasNext={!!listed.nextCursor} lastVisitedPage={cursors.length}
        onPageChange={target => { setPage(target - 1); setData(undefined); }}
        onPageSizeChange={size => { setPageSize(size); setPage(0); setCursors([""]); setData(undefined); }}
        onPrevious={() => { setPage(value => value - 1); setData(undefined); }}
        onNext={() => { setCursors(previous => [...previous.slice(0, page + 1), listed.nextCursor]); setPage(value => value + 1); setData(undefined); }} />}>
      <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">{!["accounts", "reviews", "tickets"].includes(module) && "旧环境只读接入。"}{module === "withdrawals" && "沙箱记录，不代表真实付款。"}金额与统计沿用旧服务口径。</p>
      {unsupported && <p className="text-sm text-muted-foreground">旧版兑换码仅提供生成和下载，没有只读历史接口。本批不支持生成操作。</p>}
      {module === "tickets" && <TicketRealtimeStatus status={realtime} />}
      {module === "tickets" && <p className="text-sm text-muted-foreground">打开会话即标记已读；回复后可继续接收用户消息。</p>}
      {awaitingQuery && <p className="text-sm text-muted-foreground">输入旧环境账号 ID 后查询；不会读取新环境账号目录。</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}{data ? " 已保留上次读取的内容。" : ""}</p>}
      {busy && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取旧环境…</p></DeferredLoading>}
      {listed && <DataTable columns={prefs.visibleColumns} columnEditor={prefs.editor} sizing={prefs.sizing} rows={listed.items} rowKey={(row, index) => str(row.id) || index} rowOffset={page * pageSize} empty={!busy && <p className="p-4 text-sm text-muted-foreground">暂无记录</p>} />}
      {data && !isList && <DataView data={legacyDisplayData(data)} />}
      {module === "billing" && data && <div className="grid gap-4">{[["ledger", "流水", "ledger_cursor"], ["executions", "调用记录", "execution_cursor"]].map(([field, label, cursorKey]) =>
        <LegacyBillingPagination key={`${query.account_id}:${pageSize}:${field}`} label={label} data={object(data[field])} cursor={query[cursorKey] || ""} pageSize={pageSize} loading={busy}
          onCursor={cursor => setQuery({ ...query, [cursorKey]: cursor })}
          onSize={size => { setPageSize(size); setQuery({ ...query, ledger_cursor: "", execution_cursor: "" }); setData(undefined); }} />)}</div>}
      {module === "dashboard" && data && query.view === "push" && <ListPagination page={Number(data.push_page || 1)}
        pageSize={Number(data.push_page_size || 20)} total={typeof data.push_total === "number" ? data.push_total : undefined}
        loading={busy} hasPrevious={Number(data.push_page || 1) > 1} hasNext={data.push_has_more === true}
        summary="每页固定 20 条" onPageChange={page => { setQuery({ ...query, push_page: String(page) }); setData(undefined); }}
        onPrevious={() => { setQuery({ ...query, push_page: String(Number(data.push_page) - 1) }); setData(undefined); }}
        onNext={() => { setQuery({ ...query, push_page: String(Number(data.push_page) + 1) }); setData(undefined); }} />}
    </ListPage>
    {selected && <RightDrawer title={module === "tickets" ? "客服会话" : `${pageTitle}详情`} dirty={conversationState.dirty} busy={conversationState.busy} description="旧环境记录" onClose={() => { setSelected(undefined); setDetail(undefined); setBefore(""); setConversationState({ dirty: false, busy: false }); if (module === "tickets") setRefresh(value => value + 1); }}>
      {detailBusy && <DeferredLoading><p role="status">正在读取详情…</p></DeferredLoading>}
      {detailError && <p role="alert" className="text-sm text-destructive">{detailError}</p>}
      {detail && (module === "tickets" ? <TicketConversation key={str(detail.id)} ticket={detail} onStateChange={setConversationState} onUpdate={setDetail} /> : <DataView data={legacyDisplayData(detail)} />)}
      {detail && !detailBusy && !detailError && <LegacyWriteActions module={module} row={{ ...selected, ...detail }} profile={profile} onSaved={() => {
        setSelected(undefined); setDetail(undefined); setBefore(""); setRefresh(value => value + 1);
      }} />}
      {module === "accounts" && detail?.next_day && <Button className="mt-4" variant="outline" disabled={detailBusy} onClick={() => setBefore(str(detail.next_day))}>查看更早的每日活跃记录</Button>}
    </RightDrawer>}
  </>;
}

function LegacyBillingPagination({ label, data, cursor, pageSize, loading, onCursor, onSize }: {
  label: string; data: Row; cursor: string; pageSize: number; loading: boolean;
  onCursor: (cursor: string) => void; onSize: (size: number) => void;
}) {
  const [cursors, setCursors] = useState([""]);
  const index = cursors.indexOf(cursor);
  const next = () => {
    const nextCursor = str(data.next_cursor);
    setCursors([...cursors.slice(0, index + 1), nextCursor]); onCursor(nextCursor);
  };
  return <section aria-label={`${label}分页`} className="grid gap-2"><h3 className="text-sm font-medium">{label}</h3>
    <ListPagination page={index + 1} pageSize={pageSize} loading={loading} count={Array.isArray(data.items) ? data.items.length : undefined}
      total={typeof data.total === "number" ? data.total : undefined} hasPrevious={index > 0} hasNext={!!data.next_cursor}
      lastVisitedPage={cursors.length} onPageSizeChange={onSize} onPageChange={page => onCursor(cursors[page - 1])}
      onPrevious={() => onCursor(cursors[index - 1])} onNext={next} />
  </section>;
}
