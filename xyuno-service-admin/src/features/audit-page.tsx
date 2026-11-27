import { useTableColumns } from "@/lib/table-columns";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { ListPagination } from "@/components/shared/list-pagination";
import { ListToolbar } from "@/components/shared/list-layout";
import { defaultTablePageSize, ListPage, DataTable, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { useEffect, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useSession } from "@/api/session";
import { display, type RecordValue } from "@/api/client";
import {
  defaultAuditRange,
  auditRangeError,
  type AuditPageData,
} from "@/api/audit";
import { displayChinaTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog } from "@/components/shared/dialog";
import { StatusBadge } from "@/components/shared/status-badge";
import { statuses } from "@/app/modules";

export function AuditPage() {
  const { platform, preview } = useSession();
  const search = useSearch({ strict: false }) as Record<
    string,
    string | undefined
  >;
  const navigate = useNavigate(),
    defaults = defaultAuditRange();
  const from = search.from || search.day || defaults.from,
    to = search.to || search.day || defaults.to;
  const status =
    search.status || (search.queue === "attention" ? "uncertain" : "");
  const selectedStatuses = search.statuses?.split(",") ?? (status ? [status] : []);
  const [draft, setDraft] = useState(search.q || ""),
    [version, refresh] = useState(0);
  const [data, setData] = useState<AuditPageData>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [cursors, setCursors] = useState<string[]>([""]),
    [index, setIndex] = useState(0),
    [detail, setDetail] = useState<RecordValue>();
  const [asOf, setAsOf] = useState(search.as_of || "");
  const [pageSize, setPageSize] = useState<number>(defaultTablePageSize);
  const [sort,setSort] = useState<TableSort>(null);
  const filters = new URLSearchParams({ from, to, limit: String(pageSize), with_filter_options: "1" });
  if (sort) filters.set("sort", sort.columnId + ":" + sort.direction);
  if (search.statuses) filters.set("statuses",search.statuses);
  else if (status) filters.set("status", status);
  if (search.target !== undefined) filters.set("target", search.target);
  if (search.q) filters.set("q", search.q);
  const key = filters.toString(),
    cursor = cursors[index] || "";
  const validation = auditRangeError(from, to);
  useEffect(() => {
    setCursors([""]);
    setIndex(0);
    setAsOf(search.as_of || "");
    setDetail(undefined);
    setDraft(search.q || "");
  }, [key, search.as_of]);
  useEffect(() => {
    setData(undefined);
  }, [platform,key,cursor,asOf,validation]);
  useEffect(() => {
    setError("");
    if (!platform || validation) {
      setBusy(false);
      return;
    }
    const abort = new AbortController();
    setBusy(true);
    const params = new URLSearchParams(key);
    if (cursor) params.set("cursor", cursor);
    if (asOf) params.set("as_of", asOf);
    platform
      .request<AuditPageData>("/audit?" + params, undefined, abort.signal)
      .then(
        (result) => {
          if (!abort.signal.aborted) {
            setData(result);
          }
        },
        (e) => {
          if (!abort.signal.aborted) { if ([401,403].includes(e.status)) setData(undefined); setError(e.message); }
        },
      )
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [platform, key, cursor, asOf, version, validation]);
  function filter(patch: Record<string, string | undefined>) {
    setCursors([""]);
    setIndex(0);
    setAsOf("");
    void navigate({
      to: ".",
      search: (prev) => ({
        ...prev,
        from,
        to,
        status: status || undefined,
        ...patch,
        day: undefined,
        queue: undefined,
        as_of: undefined,
      }),
    });
  }
  const columns: DataColumn<RecordValue>[] = [
    { id: "created_at", sortable: true, header: "发生时间（北京时间）", cellClassName: "whitespace-nowrap", cell: row => displayChinaTime(row.created_at) },
    { id: "action", sortable: true, header: "动作", cell: row => display(row.action) },
    { id: "target", sortable: true, header: "管理对象", cell: row => display(row.target) },
    { id: "actor_id", sortable: true, header: "操作人", cell: row => display(row.actor_id) },
    { id: "status", filter: {
      options: [...new Set(["completed","failed","uncertain","running","pending","pending_reconcile","cancelled","unknown",...selectedStatuses,...(data?.statuses ?? [])])].map(value => [value,statuses[value] || value] as const),
      values: selectedStatuses, onChange: values => filter({status:undefined,statuses:values.join(",") || undefined}),
    }, header: "结果", cell: row => <StatusBadge value={row.status} inTable /> },
    { id: "actions", header: "操作", fixed: true, cell: row => <Button variant="ghost" size="sm" onClick={() => setDetail(row)}>详情</Button> },
  ];
  const columnPrefs = useTableColumns("service", "audit", columns);
  return (
    <>
      <ListPage description="按发生时间查询 · 北京时间"
        filters={<ListToolbar refresh={
          <Button
            disabled={busy || preview}
            variant="outline"
            size="sm"
            onClick={() => {
              filter({});
              refresh((v) => v + 1);
            }}
          >
            刷新
          </Button>
        }>
          <form
            className="flex min-w-0 max-w-full flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              filter({ q: draft || undefined });
            }}
          >
            <DatePicker label="开始日期" value={from} required onChange={date => filter({ from: date })} />
            <DatePicker label="结束日期" value={to} required onChange={date => filter({ to: date })} />

            <Input
              className="h-8 w-48 min-w-0 max-w-full"
              aria-label="搜索审计"
              placeholder="动作、对象或操作人"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <Button type="submit" size="sm">查询</Button>
          </form>
        </ListToolbar>}
        pagination={<ListPagination page={index + 1} lastVisitedPage={cursors.length} onPageChange={target => setIndex(target - 1)} pageSize={pageSize} total={data?.total}
          busy={busy} hasNext={!!data?.next_cursor}
          summary={data?.as_of ? "读取时间 " + displayChinaTime(data.as_of) : undefined}
          onPageSize={size => { setCursors([""]); setIndex(0); setAsOf(search.as_of || ""); setPageSize(size); }}
          previous={() => setIndex(i => i - 1)}
          next={() => {
            if (!data?.next_cursor) return;
            setAsOf(data.as_of);
            if (cursors[index + 1] !== data.next_cursor) setCursors([...cursors.slice(0, index + 1), data.next_cursor]);
            setIndex(i => i + 1);
          }} />}>
        {search.target !== undefined && (
          <div className="flex items-center gap-3 text-sm">
            管理对象　{search.target || "未指定对象"}
            <Button variant="link" onClick={() => filter({ target: undefined })}>
              查看全部对象
            </Button>
          </div>
        )}
        {(error || validation) && (
          <p role="alert" className="text-destructive">
            {validation || error}
          </p>
        )}
        {!data && <p className="text-sm text-muted-foreground" aria-live="polite">
          {busy ? <DeferredLoading>正在读取…</DeferredLoading> : preview ? "登录后查看审计记录" : "尚未读取"}
        </p>}
        <DataTable columnEditor={columnPrefs.editor} sorting={{ value:sort,onChange: next => {setCursors([""]);setIndex(0);setSort(next);} }} columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rowOffset={index * pageSize} rows={data?.items ?? []} rowKey={row => String(row.id)}
          empty={!busy && data?.total === 0 && <p className="p-6 text-sm text-muted-foreground">所选日期和筛选条件下没有记录。</p>} />
      </ListPage>
      {detail && (
        <Dialog closeLabel="关闭" title="审计详情" onClose={() => setDetail(undefined)}>
          <dl className="dialog-fields">
            {[
              "id",
              "action",
              "target",
              "actor_id",
              "status",
              "created_at",
              "result",
            ].map((key) => (
              <div key={key}>
                <dt className="text-muted-foreground">
                  {
                    (
                      {
                        id: "记录编号",
                        action: "动作",
                        target: "管理对象",
                        actor_id: "操作人",
                        status: "结果",
                        created_at: "发生时间（北京时间）",
                        result: "返回信息",
                      } as Record<string, string>
                    )[key]
                  }
                </dt>
                <dd className="break-all">
                  {key === "created_at"
                    ? displayChinaTime(detail[key])
                    : display(detail[key])}
                </dd>
              </div>
            ))}
          </dl>
        </Dialog>
      )}
    </>
  );
}
