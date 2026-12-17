import { accountReturnFilters } from "../accounts/account-return";
import { RequestNotification } from "@/live/shared/lists/request-notification";
import { useTableColumns } from "@/lib/table-columns";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { TableText } from "@/components/ui/table";
import { ListPagination, useUrlListPaging } from "../../shared/lists/list-pagination";
import { metricDescriptions } from "../../shared/metrics/metric-descriptions";
import { MetricHelp, MetricLabel } from "../../shared/metrics/metric-help";
import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { FilterField, DataTable, ListPage, type DataColumn } from "@xinyuzhou/admin-ui";
import { object, rows, str, type Row } from "../../infra/api";
import { channels } from "../billing/billing-display";
import { useResourceRead } from "../../infra/resource";
import { display } from "../../shared/display";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ListEmpty } from "../../shared/lists/list-layout";
import { useQuery } from "../../infra/query";
import { Bytes, ContentBreakdown, ContentMetrics, dateRange, filterSearch, ModelBreakdown, ModelMetrics, numberText, percent } from "./statistics-summary";

import { apiSort, sortParam, sortableColumns } from "../billing/billing-sort";
const rankFields = { requests:"request_count", total_tokens:"total_tokens", coverage:"coverage_pct", average:"tokens_per_request", bytes:"total_bytes", assets:"asset_bytes", last_request:"last_request_at" };
const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground";

function Filters({query, onApply, views, refreshControl}: {
  query: Record<string,string>; onApply: (patch: Record<string,string | undefined>) => void;
  views: ReactNode; refreshControl: ReactNode;
}) {
  const applied = {...dateRange(7), model:"", channel:"", tenant_id:"", ...filterSearch(query)};
  const [draft, setDraft] = useState(applied);
  const [open, setOpen] = useState(false);
  const change = (field: string, value: string) => setDraft(prev => ({...prev, [field]: value}));
  const scope = [
    applied.tenant_id && `租户 ${applied.tenant_id}`,
    query.user_id && `用户 ${query.user_id}`,
    applied.model && `模型 ${applied.model}`,
    applied.channel && channels[applied.channel],
  ].filter(Boolean).join(" · ");
  function field(key: "model" | "tenant_id", label: string) {
    return <FilterField label={label}><Input value={draft[key]} className="min-w-0 text-foreground" placeholder="全部"
        onChange={e => change(key, e.target.value)} /></FilterField>;
  }
  const submit = () => {
    onApply(Object.fromEntries(Object.entries(draft).map(([k,v]) => [k, v.trim() || undefined])));
    setOpen(false);
  };
  return <section aria-label="统计筛选" className="min-w-0">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {views}
      <div className="flex min-w-0 flex-1 basis-72 flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">期间用量</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {applied.date_from + " 至 " + applied.date_to + "（北京时间）"}
        </span>
        {scope && <span className="break-all text-xs text-muted-foreground">{scope}</span>}
      </div>
      <div className="ms-auto flex flex-wrap items-center gap-1">
        {[1,7,30].map(days => {
          const range = dateRange(days);
          const selected = applied.date_from === range.date_from && applied.date_to === range.date_to;
          return <Button key={days} type="button" aria-pressed={selected} size="sm" variant={selected ? "secondary" : "ghost"}
            onClick={() => onApply(range)}>{days === 1 ? "今日" : `近 ${days} 日`}</Button>;
        })}
        <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起筛选" : "筛选"}</Button>
        {refreshControl}
      </div>
    </div>
    {open && <form className="mt-2 flex min-w-0 flex-wrap items-center gap-2 border-t pt-2"
      onSubmit={e => {e.preventDefault(); submit();}}>
      {field("tenant_id","所属租户")}
      <DatePicker required label="开始日期" value={draft.date_from} max={draft.date_to} onChange={v => change("date_from", v)} />
      <DatePicker required label="结束日期" value={draft.date_to} min={draft.date_from} onChange={v => change("date_to", v)} />
      {field("model","公开模型")}
      <FilterField label="接入渠道">
        <SelectControl className={selectClass} value={draft.channel} onValueChange={e => change("channel", e)}>
          <option value="">全部</option>{Object.entries(channels).map(([key,name])=><option key={key} value={key}>{name}</option>)}
        </SelectControl>
      </FilterField>
      <div className="flex items-center gap-1">
        <Button size="sm">查询</Button><Button type="button" size="sm" variant="ghost" onClick={() => {
          setDraft({...dateRange(7),model:"",channel:"",tenant_id:""});
          onApply({tenant_id:undefined, date_from:undefined,date_to:undefined,model:undefined,channel:undefined,user_id:undefined});
          setOpen(false);
        }}>重置</Button>
      </div>
    </form>}
  </section>;
}
function Ranking({data,query,update,paging,refresh,loading}: {loading:boolean; refresh: () => void; paging: ReturnType<typeof useUrlListPaging>; data: Row; query: Record<string,string>; update: (patch: Record<string,string|undefined>)=>void}) {
  const items = rows(data.items);
  const filters = {...filterSearch(query), date_from:str(object(data.window).date_from), date_to:str(object(data.window).date_to)};
  const account: DataColumn<Row> = { id: "user", header: "用户", cell: row => {
    const id = str(row.account_id), tenant = str(row.tenant_id), uid = str(row.user_id);
    return <>
      {id ? <Link className="font-medium text-primary hover:underline" to="/$module" params={{module:"accounts"}}
        search={{...filters, tenant_id:tenant, record:id, view:"statistics"}}><TableText interactive>{str(row.account_name) || id}</TableText></Link> :
        <Link className="font-medium text-primary hover:underline" to="/$module" params={{module:"system-models"}}
          search={{...filters,tenant_id:tenant,user_id:uid}}><TableText interactive>{uid} · 未关联账号</TableText></Link>}
      {row.product_status && <small className="ms-2 text-muted-foreground"><TableText>{display(row.product_status)}</TableText></small>}
    </>;
  } };
  const metric = (id: string, label: string, cell: DataColumn<Row>["cell"]): DataColumn<Row> => ({
    id, label, header: <MetricLabel label={label} description={metricDescriptions[label.replace(/^(期间|当前)/, "")]} />, cell, align: "end",
  });
  const columns = [
    account,
    { id: "tenant", header: "租户", cell: (row: Row) => <TableText>{str(row.tenant_id)}</TableText> },
    metric("requests", "期间请求数", row => numberText(row.request_count)),
    metric("token_io", "期间输入 / 输出 Token", row => numberText(row.input_tokens) + " / " + numberText(row.output_tokens)),
    metric("total_tokens", "期间已知 Token", row => numberText(row.total_tokens)),
    metric("coverage", "完整覆盖率", row => percent(row.coverage_pct)),
    metric("average", "单次平均 Token", row => numberText(row.tokens_per_request)),
    metric("content", "当前消息 / 作品", row => row.account_id ? numberText(row.message_count) + " / " + numberText(row.work_count) : "未关联"),
    metric("bytes", "当前内容逻辑量", row => row.account_id ? <Bytes value={row.total_bytes} /> : "未关联"),
    metric("assets", "当前去重附件量", row => row.account_id ? <Bytes value={row.asset_bytes} /> : "未关联"),
    { id: "last_request", label: "最近模型请求", header: <MetricLabel label="最近模型请求" />,
      cell: (row: Row) => display(row.last_request_at, "updated_at") },
  ];
  const [metricKey, direction = "desc"] = (query.sort || "total_tokens").split(":");
  const sort = apiSort(query.sort ? metricKey + ":" + direction : undefined, rankFields);
  const prefs = useTableColumns("business", "statistics-users", sortableColumns(columns, rankFields));
  return <ListPage filters={<ListToolbar embedded refresh={refresh} loading={loading}>
    <div className="flex flex-wrap items-center gap-3"><h2 className="font-semibold">用户明细</h2><MetricHelp label="用户明细" description="请求数、Token 和覆盖率按所选期间统计；消息、作品、内容逻辑量和附件为当前保留存量，仅受租户范围影响。可通过列设置查看完整指标。" />
    </div></ListToolbar>}
    pagination={<ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous} onFirst={paging.first}
        hasNext={!!data.next_cursor} onNext={() => paging.next(str(data.next_cursor))}
        count={items.length} total={typeof data.total === "number" ? data.total : undefined} summary={data.as_of && "统计截至 " + display(data.as_of,"updated_at")} />}>
    {data.ready === false ? <ListEmpty title="历史内容回填中" description="回填完成后显示完整排行。" /> :
      !items.length ? <ListEmpty title="暂无符合条件的用户" /> :
      <DataTable columnEditor={prefs.editor} sorting={{ value:sort, onChange:next => update({sort:sortParam(next,rankFields),cursor:undefined}) }} rows={items} columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={paging.page === undefined ? undefined : (paging.page - 1) * paging.pageSize} rowKey={r => JSON.stringify([r.tenant_id, r.account_id, r.user_id])} />}
  </ListPage>;
}
export function DataStatisticsPage() {
  const [query, update] = useQuery();
  // Legacy content links now open the combined overview, preserving their tenant scope.
  const tab = query.view === "users" ? "users" : "overview";
  const params = new URLSearchParams(filterSearch(query));
  const paging = useUrlListPaging(JSON.stringify([tab, query.sort, params.toString()]), query, update);
  if (tab === "users") {
    params.set("limit",String(paging.pageSize));
    if (query.sort) params.set("sort",query.sort);
    if (paging.cursor) params.set("cursor",paging.cursor);
  }
  const {data, loading, error, refresh} = useResourceRead("product/data-statistics/" + (tab === "users" ? "users" : "overview") + "?" + params, true);
  const contentParams = new URLSearchParams({include:"content"});
  if (query.tenant_id) contentParams.set("tenant_id", query.tenant_id);
  // Content remains readable independently when billing is unavailable.
  const content = useResourceRead(tab === "overview" ? "product/data-statistics/overview?" + contentParams : "", true);
  const refreshAll = () => { refresh(); if (tab === "overview") content.refresh(); };
  return <section className="@container min-w-0" aria-label="用户数据统计">
    <Tabs value={tab} onValueChange={view => update({view,cursor:undefined})} className="grid min-w-0 gap-4">
      <Filters key={JSON.stringify([tab,filterSearch(query)])} query={query} onApply={patch => update({...patch,cursor:undefined})}
        views={<TabsList aria-label="用户统计视图"><TabsTrigger value="overview">总览</TabsTrigger><TabsTrigger value="users">用户明细</TabsTrigger></TabsList>}
        refreshControl={(tab !== "users" || !data) && <Button size="sm" variant="outline" disabled={loading || content.loading} onClick={refreshAll}>刷新</Button>} />
      <TabsContent value={tab} className="grid min-w-0 gap-4">
        {loading && !data && <DeferredLoading><p role="status">正在读取{tab === "users" ? "用户明细" : "期间模型用量"}…</p></DeferredLoading>}
        <RequestNotification message={error} retained={!!data} onRetry={tab === "users" && query.cursor ? () => update({cursor:undefined}) : refresh} />
        {data && (tab === "users" ? <Ranking data={data} query={query} update={update} paging={paging} refresh={refresh} loading={loading} /> :
          <><ModelMetrics data={data} overview /><ModelBreakdown data={data} compact /></>)}
        {tab === "overview" && <>
          {content.loading && !content.data && <DeferredLoading><p role="status">正在读取当前内容存量…</p></DeferredLoading>}
          <RequestNotification message={content.error} retained={!!content.data} onRetry={content.refresh} />
          {content.data && <><ContentMetrics data={content.data} overview /><ContentBreakdown data={content.data} compact /></>}
        </>}
      </TabsContent>
    </Tabs>
  </section>;
}
export function AccountStatistics({row}: {row: Row}) {
  const [query,update] = useQuery();
  const [draft,setDraft] = useState({...dateRange(7),model:"",...filterSearch(query)});
  const [tab, setTab] = useState("summary");
  const filters = filterSearch(query);
  const params = tab === "content" ? new URLSearchParams({include:"content"}) : new URLSearchParams(filters);
  const {data,loading,error,refresh} = useResourceRead("product/accounts/" + encodeURIComponent(str(row.id)) + "/data-statistics?" + params, true);
  const window = object(data?.window);
  return <Tabs value={tab} onValueChange={setTab}>
    <form aria-label="账号用量筛选" className="flex flex-wrap items-end gap-2" onSubmit={event=>{event.preventDefault();update({date_from:draft.date_from,date_to:draft.date_to,model:draft.model || undefined});}}>
      <DatePicker required label="开始日期" value={draft.date_from} max={draft.date_to} onChange={value=>setDraft(previous=>({...previous,date_from:value}))} />
      <DatePicker required label="结束日期" value={draft.date_to} min={draft.date_from} onChange={value=>setDraft(previous=>({...previous,date_to:value}))} />
      <FilterField label="公开模型"><Input placeholder="全部" value={draft.model} onChange={event=>setDraft(previous=>({...previous,model:event.target.value}))} /></FilterField>
      <Button size="sm">查询</Button>
    </form>
    <TabsList aria-label="账号统计视图"><TabsTrigger value="summary">概览</TabsTrigger>
    <TabsTrigger value="model">模型用量</TabsTrigger><TabsTrigger value="content">内容构成</TabsTrigger></TabsList>
    {loading && !data && <DeferredLoading><p role="status">正在读取账号统计…</p></DeferredLoading>}
    <RequestNotification message={error} retained={!!data} onRetry={refresh} />
    {data && <TabsContent value={tab} className="grid gap-3 pt-2">
      {tab === "content" ? <><ContentMetrics data={data} /><ContentBreakdown data={data} /></> :
        <><ModelMetrics data={data} />
        {tab === "summary" ? <ContentMetrics data={data} /> : <>
          {row.upstream_user_id && <Button size="sm" variant="outline" asChild className="justify-self-start"><Link to="/$module" params={{module:"system-models"}}
            search={{...filters,tenant_id:str(row.tenant_id),user_id:str(row.upstream_user_id),date_from:str(window.date_from),date_to:str(window.date_to),return_account_id:str(row.id),return_account_tenant:str(row.tenant_id),return_account_query:JSON.stringify(accountReturnFilters(query))}}>查看系统模型用量</Link></Button>}
          <ModelBreakdown data={data} />
        </>}</>}
    </TabsContent>}
  </Tabs>;
}
