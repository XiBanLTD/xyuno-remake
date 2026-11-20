import { ListPagination } from "@/components/shared/list-pagination";
import { ListToolbar } from "@/components/shared/list-layout";
import { FilterField, ListPage, DataTable, useTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";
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
  const [draft, setDraft] = useState(search.q || ""),
    [version, refresh] = useState(0);
  const [data, setData] = useState<AuditPageData>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [cursors, setCursors] = useState<string[]>([""]),
    [index, setIndex] = useState(0),
    [detail, setDetail] = useState<RecordValue>();
  const [asOf, setAsOf] = useState(search.as_of || "");
  const [pageSize, setPageSize] = useState(50);
  const filters = new URLSearchParams({ from, to, limit: String(pageSize) });
  if (status) filters.set("status", status);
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
  }, [key, search.as_of, version]);
  useEffect(() => {
    setError("");
    setData(undefined);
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
          if (!abort.signal.aborted) setError(e.message);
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
    { id: "created_at", header: "发生时间（北京时间）", cellClassName: "whitespace-nowrap", cell: row => displayChinaTime(row.created_at) },
    { id: "action", header: "动作", cell: row => display(row.action) },
    { id: "target", header: "管理对象", cell: row => display(row.target) },
    { id: "actor_id", header: "操作人", cell: row => display(row.actor_id) },
    { id: "status", header: "结果", cell: row => <StatusBadge value={row.status} inTable /> },
    { id: "actions", header: "操作", fixed: true, cell: row => <Button variant="ghost" size="sm" onClick={() => setDetail(row)}>详情</Button> },
  ];
  const columnPrefs = useTableColumns("service", "audit", columns);
  return (
    <>
      <ListPage description="按发生时间查询 · 北京时间"
        filters={<ListToolbar editor={columnPrefs.editor} refresh={
          <Button
            disabled={busy || preview}
            variant="outline"
            onClick={() => {
              filter({});
              refresh((v) => v + 1);
            }}
          >
            刷新
          </Button>
        }>
          <form
            className="flex min-w-0 max-w-full flex-wrap items-center gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              filter({ q: draft || undefined });
            }}
          >
            <FilterField label="开始日期">
              <Input
                type="date"
                value={from}
                onInput={(e) => {
                  if (e.currentTarget.value) filter({ from: e.currentTarget.value });
                }}
              />
            </FilterField>
            <FilterField label="结束日期">
              <Input
                type="date"
                value={to}
                onInput={(e) => {
                  if (e.currentTarget.value) filter({ to: e.currentTarget.value });
                }}
              />
            </FilterField>
            <FilterField label="结果">
              <select
                className="h-9 rounded-md border bg-background px-3"
                value={status}
                onChange={(e) => filter({ status: e.target.value || undefined })}
              >
                <option value="">全部结果</option>
                {[
                  "completed",
                  "failed",
                  "uncertain",
                  "running",
                  "pending",
                  "pending_reconcile",
                  "cancelled",
                  "unknown",
                ].map((s) => (
                  <option key={s} value={s}>
                    {statuses[s] || s}
                  </option>
                ))}
                {status &&
                  ![
                    "completed",
                    "failed",
                    "uncertain",
                    "running",
                    "pending",
                    "pending_reconcile",
                    "cancelled",
                    "unknown",
                  ].includes(status) && <option>{status}</option>}
              </select>
            </FilterField>
            <Input
              className="w-64"
              aria-label="搜索审计"
              placeholder="动作、对象或操作人"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <Button type="submit">查询</Button>
          </form>
        </ListToolbar>}
        pagination={<ListPagination page={index + 1} pageSize={pageSize} total={data?.total}
          busy={busy} hasNext={!!data?.next_cursor}
          summary={data?.as_of ? "读取时间 " + displayChinaTime(data.as_of) : undefined}
          onPageSize={size => { setCursors([""]); setIndex(0); setAsOf(search.as_of || ""); setPageSize(size); }}
          previous={() => setIndex(i => i - 1)}
          next={() => {
            if (!data?.next_cursor) return;
            setAsOf(data.as_of);
            setCursors([...cursors.slice(0, index + 1), data.next_cursor]);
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
          {busy ? "正在读取…" : preview ? "登录后查看审计记录" : "尚未读取"}
        </p>}
        <DataTable columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rowOffset={index * pageSize} rows={busy ? [] : data?.items ?? []} rowKey={row => String(row.id)}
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
