import { DataTable, FilterField, ListPage, SelectControl, useColumnWidths, type DataColumn } from "@xinyuzhou/admin-ui";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { RightDrawer } from "@/components/shared/right-drawer";
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableText } from "@/components/ui/table";
import { useTableColumns } from "@/lib/table-columns";
import { useAdmin } from "../../auth/session";
import { apiPath, download, rows, str, type Row } from "../../infra/api";
import { useResourceRead } from "../../infra/resource";
import { ActionDialog } from "../../shared/action-dialog";
import type { FormSpec } from "../../shared/forms/model";
import { AppliedFilters } from "../../shared/lists/applied-filters";
import { FilterBar } from "../../shared/lists/filter-bar";
import { ListPagination, useListPaging } from "../../shared/lists/list-pagination";
import { ListReadState, ListState } from "../../shared/lists/list-state";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { cdkPath, cdkStatus, dateLabels, displayTime, downloadGeneratedCodes, emptyFilters, exportCodes, filterParams, generationSpec, points, revokeSpec } from "./model";

function useCodeList(base: string, filters = "") {
  const paging = useListPaging(base + "?" + filters);
  const query = new URLSearchParams(filters);
  query.set("limit", String(paging.pageSize));
  if (paging.cursor) query.set("cursor", paging.cursor);
  const read = useResourceRead(base ? apiPath(base, query) : "");
  const items = rows(read.data?.items);
  const next = str(read.data?.next_cursor);
  const pagination = read.data && <ListPagination page={paging.page} pageSize={paging.pageSize}
    onPageChange={paging.goToPage} lastVisitedPage={paging.lastVisitedPage} onPageSizeChange={paging.setPageSize}
    onPrevious={paging.previous} hasPrevious={paging.hasPrevious} hasNext={!!next}
    onNext={() => paging.next(next)} count={items.length} loading={read.loading} />;
  return { ...read, items, pagination, rowOffset: (paging.page - 1) * paging.pageSize };
}

const claimColumns: DataColumn<Row>[] = [
  { id: "account_id", header: "领取账号", cell: row => <TableText>{str(row.account_id)}</TableText> },
  { id: "created_at", header: "领取时间", cell: row => displayTime(row.created_at) },
  { id: "amount", header: "领取积分", align: "end", cell: row => points(row.amount) },
];

function ClaimsDrawer({ row, onClose }: { row: Row; onClose: () => void }) {
  const sizing = useColumnWidths("business:cdk-claims");
  const list = useCodeList(cdkPath + "/" + encodeURIComponent(str(row.id)) + "/claims");
  return <RightDrawer title="领取明细" description={str(row.id)} onClose={onClose}>
    <div className="grid gap-4">
      <ListReadState loading={list.loading} error={list.error} retained={!!list.data}
        retry={list.refresh} label="领取明细" compact />
      {!!list.items.length && <DataTable tableLabel="领取记录" showRowNumber={false} columns={claimColumns}
        rows={list.items} rowKey={item => str(item.account_id)} sizing={sizing} rowOffset={undefined} />}
      {list.data && !list.items.length && <ListState title="暂无领取记录" compact />}
      {list.pagination}
    </div>
  </RightDrawer>;
}

function GeneratedCodes({ result, onClose }: { result: Row; onClose: () => void }) {
  const items = (Array.isArray(result.items) ? rows(result.items) : [result]).filter(item => item.code);
  const text = items.map(item => str(item.code)).join("\n");
  const batch = str(result.batch_id);
  return <section aria-label="本次生成结果" className="grid gap-3 rounded-xl border bg-card p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid min-w-0 gap-1">
        <h2 className="font-semibold">本次生成结果</h2>
        <p role="status" className="text-sm text-muted-foreground">
          {items.length ? `已生成 ${items.length} 个兑换码。请在离开页面前复制或下载明文。` : "生成成功。响应未包含可复制的兑换码。"}
        </p>
        {batch && <p className="break-all text-sm text-muted-foreground">批次 {batch}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {items.length > 0 && <>
          <Button size="sm" onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              toast.success("兑换码已复制");
            } catch {
              toast.error("复制失败，请下载或手动复制。");
            }
          }}>{items.length === 1 ? "复制兑换码" : "复制全部"}</Button>
          <Button size="sm" variant="outline" onClick={() => items.length === 1 && !batch ? download("兑换码.txt", text) : downloadGeneratedCodes(items)}>下载明文</Button>
        </>}
        <Button size="sm" variant="ghost" onClick={onClose}>收起结果</Button>
      </div>
    </div>
    {!!items.length && <ul className="grid max-h-48 gap-2 overflow-auto sm:grid-cols-2">
      {items.map(item => <li key={str(item.id)} className="grid rounded-lg bg-muted/50 px-3 py-2">
        <span className="break-all text-xs text-muted-foreground">{str(item.id)}</span>
        <code className="select-all break-all text-sm">{str(item.code)}</code>
      </li>)}
    </ul>}
  </section>;
}

export function ExchangeCodesPage() {
  const { token, target, profile } = useAdmin();
  const canManage = ["superadmin", "admin", "dealer"].includes(str(profile.role));
  const [draft, setDraft] = useState(emptyFilters);
  const [filters, setFilters] = useState(emptyFilters);
  const [filterError, setFilterError] = useState("");
  const filterButton = useRef<HTMLButtonElement>(null);
  const list = useCodeList(canManage ? cdkPath : "", filterParams(filters).toString());
  const [claims, setClaims] = useState<Row>();
  const [action, setAction] = useState<{ spec: FormSpec; revoke?: boolean }>();
  const [generated, setGenerated] = useState<Row>();
  const [exporting, setExporting] = useState(false);
  const exportRequest = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => exportRequest.current?.abort(), []);
  const columns: DataColumn<Row>[] = [
    { id: "id", header: "兑换码标识", defaultWidth: 205, cell: row => <TableText>{str(row.id)}</TableText> },
    { id: "tenant_id", header: "租户", cell: row => str(row.tenant_id) === "*" ? "全局" : <TableText>{str(row.tenant_id)}</TableText> },
    { id: "created_at", header: "生成时间", defaultWidth: 155, cell: row => displayTime(row.created_at) },
    { id: "amount", header: "兑换积分", align: "end", cell: row => points(row.amount) },
    { id: "uses", header: "已兑 / 上限", align: "end", cell: row => `${str(row.uses)} / ${str(row.max_uses)}` },
    { id: "expires_at", header: "到期时间", defaultWidth: 155, cell: row => row.expires_at ? displayTime(row.expires_at) : "长期有效" },
    { id: "status", header: "状态", cell: row => <Badge tone={row.status === "active" ? "success" : row.status === "revoked" ? "danger" : "neutral"}>{cdkStatus[str(row.status)] || "—"}</Badge> },
    { id: "created_by", header: "操作人", cell: row => <TableText>{str(row.created_by) || "—"}</TableText> },
    { id: "batch_id", header: "批次", cell: row => <TableText>{str(row.batch_id) || "—"}</TableText> },
    { id: "actions", header: "操作", defaultWidth: 176, fixed: true, cell: row => <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="ghost" onClick={() => setClaims(row)}>领取明细</Button>
      {row.status === "active" && <Button size="sm" variant="ghost" className="text-destructive"
        onClick={() => setAction({ spec: revokeSpec(row), revoke: true })}>作废</Button>}
    </div> },
  ];
  const prefs = useTableColumns("business", "cdk", columns);
  const filterLabels = { status: "状态", batch_id: "批次", ...dateLabels };
  const applied = (Object.keys(filters) as (keyof typeof filters)[]).filter(key => filters[key]).map(key => ({
    key, label: filterLabels[key], value: key === "status" ? cdkStatus[filters[key]] : filters[key],
    onRemove: () => {
      setFilters(current => ({ ...current, [key]: "" }));
      setDraft(current => ({ ...current, [key]: "" }));
    },
  }));
  const filtered = applied.length > 0;
  function resetFilters() {
    setDraft(emptyFilters);
    setFilters(emptyFilters);
    setFilterError("");
  }
  async function exportList() {
    if (exportRequest.current) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    try {
      await exportCodes(token, target, filters, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) toast.error((error as Error).message);
    } finally {
      exportRequest.current = undefined;
      if (!controller.signal.aborted) setExporting(false);
    }
  }
  if (!canManage) return <ListPage><ListState title="没有兑换码管理权限" /></ListPage>;
  return <div className="grid min-w-0 gap-4">
    {generated && <GeneratedCodes result={generated} onClose={() => setGenerated(undefined)} />}
    <ListPage label="兑换码记录" filters={<ListToolbar embedded refresh={list.refresh} loading={list.loading}
      below={filtered && <div className="mt-3"><AppliedFilters items={applied} onClear={resetFilters}
        focusOnEmpty={() => filterButton.current?.focus()} /></div>} actions={<>
        <Button variant="outline" disabled={exporting} onClick={() => void exportList()}>{exporting ? "正在导出…" : "导出 CSV"}</Button>
        <Button variant="outline" onClick={() => setAction({ spec: generationSpec(true) })}>批量生成</Button>
        <Button onClick={() => setAction({ spec: generationSpec(false) })}>生成兑换码</Button>
      </>}>
      <FilterBar onSubmit={event => {
        event.preventDefault();
        if ((draft.created_from && draft.created_to && draft.created_from > draft.created_to) ||
          (draft.expires_from && draft.expires_to && draft.expires_from > draft.expires_to)) {
          setFilterError("截止日期不能早于起始日期。");
          return;
        }
        setFilterError("");
        setFilters({ ...draft, batch_id: draft.batch_id.trim() });
      }}>
        <FilterField label="状态">
          <SelectControl aria-label="状态" value={draft.status} onValueChange={status => setDraft(value => ({ ...value, status }))}>
            <option value="">全部状态</option>
            {Object.entries(cdkStatus).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
          </SelectControl>
        </FilterField>
        <FilterField label="批次"><Input maxLength={120} value={draft.batch_id} onChange={event => setDraft(value => ({ ...value, batch_id: event.target.value }))} /></FilterField>
        {(Object.entries(dateLabels) as [keyof typeof dateLabels, string][]).map(([key, label]) => <FilterField key={key} label={label}>
          <Input type="date" min="0001-01-01" max="9999-12-31" value={draft[key]} onChange={event => setDraft(value => ({ ...value, [key]: event.target.value }))} />
        </FilterField>)}
        <Button ref={filterButton} size="sm" variant="outline" type="submit">筛选</Button>
        {(filtered || Object.values(draft).some(Boolean)) && <Button size="sm" variant="ghost" type="button" onClick={resetFilters}>重置</Button>}
        {filterError && <p role="alert" className="w-full text-sm text-destructive">{filterError}</p>}
      </FilterBar>
    </ListToolbar>} pagination={list.pagination}>
      <ListReadState loading={list.loading} error={list.error} retained={!!list.data} retry={list.refresh} label="兑换码记录" />
      {!!list.items.length && <DataTable tableLabel="兑换码记录" columns={prefs.visibleColumns} sizing={prefs.sizing}
        columnEditor={prefs.editor} rowOffset={list.rowOffset} rows={list.items} rowKey={row => str(row.id)} className="min-w-[72rem]" />}
      {list.data && !list.items.length && <ListState title={filtered ? "没有符合条件的兑换码" : "暂无兑换码记录"}
        action={filtered && <Button variant="outline" onClick={resetFilters}>重置筛选</Button>} />}
    </ListPage>
    {claims && <ClaimsDrawer key={str(claims.id)} row={claims} onClose={() => setClaims(undefined)} />}
    {action && <ActionDialog spec={action.spec} onClose={() => setAction(undefined)} onSaved={result => {
      setAction(undefined);
      if (action.revoke) toast.success("兑换码已作废");
      else setGenerated(result);
      list.refresh();
    }} />}
  </div>;
}
