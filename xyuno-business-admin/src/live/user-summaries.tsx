import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { DataTable, DeferredLoading, ListPage, SelectControl, useTableColumns } from "@xinyuzhou/admin-ui";
import { Badge } from "@/components/shared/ui";
import { RightDrawer } from "@/components/shared/right-drawer";
import { Button } from "@/components/ui/button";
import { TableText } from "@/components/ui/table";
import { ApiError, adminRequest, object, rows, str, type Row } from "./api";
import { display } from "./components";
import { LocalCustomerProfile } from "./customer-account";
import { ListEmpty, ListIcon, ListSearch } from "./list-layout";
import { ListPagination, useListPaging } from "./list-pagination";
import { ListToolbar } from "./list-toolbar";
import { useAdmin } from "./session";

const statusOptions: [string, string][] = [["", "全部状态"], ["active", "正常"], ["suspended", "已停用"], ["deactivated", "已注销"]];
export const syncNames: Record<string, string> = { synced: "已同步", pending: "同步中", failed: "同步失败", never: "未同步" };
function time(value: Row[string]) { return value ? display(value, "created_at") : "—"; }
function SyncBadge({ row }: { row: Row }) {
  const state = str(row.sync_state);
  return <Badge>{syncNames[state] || state}</Badge>;
}
/** Users copied from the Client. Searching and opening a user read Business only, never the Client. */
export function UserSummaryPane({ tabs }: { tabs?: ReactNode }) {
  const { token } = useAdmin();
  const [search, setSearch] = useState(""), [q, setQ] = useState(""), [status, setStatus] = useState("");
  const [version, setVersion] = useState(0), [detail, setDetail] = useState<string>();
  const [page, setPage] = useState<Row>(), [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const paging = useListPaging(JSON.stringify([token, q, status]));
  const { cursor, pageSize } = paging;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(""); setPage(undefined);
    const params = new URLSearchParams({ limit: String(pageSize) });
    if (q) params.set("q", q);
    if (status) params.set("status", status);
    if (cursor) params.set("cursor", cursor);
    adminRequest(token, "product/user-summaries?" + params).then(result => {
      if (!controller.signal.aborted) Array.isArray(result.items) ? setPage(result) : setError("未能读取用户列表，请刷新。");
    }, (problem: ApiError) => { if (!controller.signal.aborted) setError(problem.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, q, status, cursor, pageSize, version]);
  const items = rows(page?.items), filtered = !!q || !!status;
  const columns = useTableColumns<Row>("business", "accounts.summaries", [
    { id: "name", header: "用户", cell: row => <Button variant="link" className="px-0" onClick={() => setDetail(str(row.account_id))}>
      <TableText interactive>{str(row.display_name) || str(row.account_id)}</TableText></Button> },
    { id: "id", header: "账号 ID", cell: row => <TableText>{str(row.account_id)}</TableText> },
    { id: "tenant", header: "所属租户", cell: row => str(row.tenant_id) || "—" },
    { id: "status", header: "账号状态", cell: row => row.status ? display(row.status, "product_status") : "—" },
    { id: "source", header: "注册来源", cell: row => row.registration_source ? display(row.registration_source, "registration_source") : "—" },
    { id: "created", header: "注册时间", cell: row => time(row.created_at) },
    { id: "login", header: "最近登录", cell: row => time(row.last_login_at) },
    { id: "sync", header: "数据同步", cell: row => <span className="inline-flex flex-wrap items-center gap-2"><SyncBadge row={row} />
      <span className="text-xs text-muted-foreground">{row.synced_at ? time(row.synced_at) : ""}</span></span> },
    { id: "actions", fixed: true, header: "操作", cell: row => <Button variant="outline" size="sm" onClick={() => setDetail(str(row.account_id))}>查看详情</Button> },
  ]);
  return <>
    <ListPage description="用户数据由 Client 同步到本系统，搜索和查看均读取本地数据，不会实时访问 Client。" tabs={tabs}
      filters={<ListToolbar embedded loading={loading} refresh={() => setVersion(v => v + 1)} columnEditor={columns.editor}>
        <form className="flex min-w-0 max-w-full flex-wrap items-center gap-2" onSubmit={event => {
          event.preventDefault(); paging.first(); setQ(search.trim());
        }}>
          <ListSearch value={search} onChange={setSearch} placeholder="搜索显示名、账号 ID 或平台用户 ID…" />
          <SelectControl aria-label="账号状态" className="h-8 w-32" value={status} onValueChange={value => { paging.first(); setStatus(value); }}>
            {statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </SelectControl>
        </form>
      </ListToolbar>}
      pagination={page && <ListPagination page={paging.page} pageSize={pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous} onPageChange={paging.goToPage} lastVisitedPage={paging.lastVisitedPage}
        hasNext={!!page.next_cursor} onNext={() => paging.next(str(page.next_cursor))} onFirst={paging.first} count={items.length} loading={loading} />}>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p>
        : !page && <DeferredLoading><p role="status">正在读取用户…</p></DeferredLoading>}
      <DataTable rows={items} rowKey={row => str(row.account_id)} rowOffset={(paging.page - 1) * pageSize}
        columns={columns.visibleColumns} sizing={columns.sizing}
        empty={page && <ListEmpty icon={<ListIcon name={filtered ? "search" : "user"} large />}
          title={filtered ? "没有符合条件的用户" : "暂无用户数据"}
          description={filtered ? "试试其他关键词或调整筛选。" : "Client 创建用户并同步后会显示在这里。"}
          action={filtered ? <Button variant="outline" onClick={() => { paging.first(); setQ(""); setSearch(""); setStatus(""); }}>重置筛选</Button> : undefined} />} />
    </ListPage>
    {detail && <UserSummaryDetail accountId={detail} onClose={() => setDetail(undefined)} />}
  </>;
}
function UserSummaryDetail({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const { token } = useAdmin();
  const [row, setRow] = useState<Row>(), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    adminRequest(token, "product/user-summaries/" + encodeURIComponent(accountId))
      .then(result => { if (current) setRow(result); }, (failure: Error) => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [accountId, token, attempt]);
  const data = row?.detail ? object(row.detail) : undefined, state = str(row?.sync_state);
  return <RightDrawer title={str(row?.display_name) || accountId} onClose={onClose}>
    {error ? <div role="alert" className="grid justify-items-start gap-3"><p>{error}</p>
        <Button variant="outline" onClick={() => setAttempt(n => n + 1)}>重试</Button></div>
      : !row ? <DeferredLoading><p role="status">正在读取用户资料…</p></DeferredLoading>
      : <div className="grid min-w-0 gap-4">
        <p role="status" className="rounded-lg bg-muted/50 p-3 text-sm">
          {state === "failed" ? "最近一次同步失败：" + (str(row.sync_error) || "未知原因") + "。以下为上次同步的数据。"
            : state === "pending" || state === "never" ? (data ? "正在同步最新数据，以下为上次同步的数据。" : "完整资料正在同步，请稍后刷新。")
            : "数据同步于 " + time(row.synced_at) + "。"}
        </p>
        {data ? <LocalCustomerProfile row={data} /> : <dl className="grid grid-cols-[6em_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
          <dt className="text-muted-foreground">账号 ID</dt><dd className="break-all">{str(row.account_id)}</dd>
          <dt className="text-muted-foreground">所属租户</dt><dd>{str(row.tenant_id) || "—"}</dd>
          <dt className="text-muted-foreground">注册时间</dt><dd>{time(row.created_at)}</dd>
          <dt className="text-muted-foreground">最近登录</dt><dd>{time(row.last_login_at)}</dd>
        </dl>}
        <p className="text-sm text-muted-foreground">停用、修改资料、SK 和积分等操作需要访问 Client。
          <Link className="ms-1 text-primary underline" to="/$module" params={{ module: "accounts" }}
            search={{ account_type: "live", record: accountId }}>前往实时账号</Link></p>
      </div>}
  </RightDrawer>;
}
