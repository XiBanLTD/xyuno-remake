import { useTableColumns } from "@/lib/table-columns";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { TableText } from "@/components/ui/table";
import { ListPagination, useUrlListPaging } from "./list-pagination";
import { metricDescriptions } from "./metric-descriptions";
import { MetricHelp, MetricLabel } from "./metric-help";
import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { FilterField, DataTable, ListPage, type DataColumn } from "@xinyuzhou/admin-ui";
import { object, rows, str, type Row } from "./api";
import { channels, useBillingRead } from "./billing-display";
import { display } from "./components";
import { ListToolbar } from "./list-toolbar";
import { ListEmpty } from "./list-layout";
import { useQuery } from "./pages";
import { Bytes, ContentBreakdown, ContentMetrics, dateRange, filterSearch, ModelBreakdown, ModelMetrics, numberText, percent } from "./statistics-summary";

import { apiSort, sortParam, sortableColumns } from "./billing-sort";
const rankFields = { requests:"request_count", total_tokens:"total_tokens", coverage:"coverage_pct", average:"tokens_per_request", bytes:"total_bytes", assets:"asset_bytes", last_request:"last_request_at" };
const sortLabels: Record<string,string> = {total_tokens: "期间已知 Token", total_bytes: "当前内容逻辑量", asset_bytes: "去重附件量", message_count: "当前消息数", work_count: "当前作品数", request_count:"请求数", coverage_pct:"完整覆盖率", tokens_per_request:"单次平均 Token", last_request_at:"最近模型请求", input_tokens:"输入 Token", output_tokens:"输出 Token"};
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
  return <section aria-label="统计筛选" className="min-w-0 rounded-xl border bg-card">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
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
    {open && <form className="flex min-w-0 flex-wrap items-center gap-2 border-t bg-muted/15 px-4 py-2"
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
  const account: DataColumn<Row> = { id: "user", header: "用户 / 租户", cell: row => {
    const id = str(row.account_id), tenant = str(row.tenant_id), uid = str(row.user_id);
    return <>
      {id ? <Link className="font-medium text-primary hover:underline" to="/$module" params={{module:"accounts"}}
        search={{...filters, tenant_id:tenant, record:id, view:"statistics"}}><TableText interactive>{str(row.account_name) || id}</TableText></Link> :
        <Link className="font-medium text-primary hover:underline" to="/$module" params={{module:"system-models"}}
          search={{...filters,tenant_id:tenant,user_id:uid}}><TableText interactive>{uid} · 未关联账号</TableText></Link>}
      <small className="ms-2 text-muted-foreground"><TableText>{tenant}{row.product_status ? " · " + display(row.product_status) : ""}</TableText></small>
    </>;
  } };
  const metric = (id: string, label: string, cell: DataColumn<Row>["cell"]): DataColumn<Row> => ({
    id, label, header: <MetricLabel label={label} description={metricDescriptions[label.replace(/^(期间|当前)/, "")]} />, cell, align: "end",
  });
  const columns = [
    account,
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
      <FilterField label="排序指标">
        <SelectControl className={selectClass} value={query.sort ? metricKey : ""} onValueChange={e => update({sort:e || undefined,cursor:undefined})}>
        <option value="">默认：期间已知 Token（降序）</option>
        {Object.entries(sortLabels).map(([key,name])=><option key={key} value={key}>{name}（{key === metricKey && direction === "asc" ? "升序" : "降序"}）</option>)}</SelectControl></FilterField>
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
  const {data, loading, error, refresh} = useBillingRead("product/data-statistics/" + (tab === "users" ? "users" : "overview") + "?" + params);
  const contentParams = new URLSearchParams({include:"content"});
  if (query.tenant_id) contentParams.set("tenant_id", query.tenant_id);
  // Content remains readable independently when billing is unavailable.
  const content = useBillingRead(tab === "overview" ? "product/data-statistics/overview?" + contentParams : "");
  const refreshAll = () => { refresh(); if (tab === "overview") content.refresh(); };
  return <section className="@container min-w-0" aria-label="用户数据统计">
    <Tabs value={tab} onValueChange={view => update({view,cursor:undefined})} className="grid min-w-0 gap-4">
      <Filters key={JSON.stringify([tab,filterSearch(query)])} query={query} onApply={patch => update({...patch,cursor:undefined})}
        views={<TabsList aria-label="用户统计视图"><TabsTrigger value="overview">总览</TabsTrigger><TabsTrigger value="users">用户明细</TabsTrigger></TabsList>}
        refreshControl={(tab !== "users" || !data) && <Button size="sm" variant="outline" disabled={loading || content.loading} onClick={refreshAll}>刷新</Button>} />
      <p className="-mt-2 text-xs text-muted-foreground">日期、模型与渠道仅筛选期间模型用量；租户范围同时影响用量和当前内容存量。</p>
      <TabsContent value={tab} className="grid min-w-0 gap-4">
        {loading && !data && <DeferredLoading><p role="status">正在读取{tab === "users" ? "用户明细" : "期间模型用量"}…</p></DeferredLoading>}
        {error && <div role="alert" className="flex flex-wrap items-center gap-3 text-destructive">
          {error}<Button size="sm" variant="outline" onClick={refresh}>重试{tab === "users" ? "用户明细" : "模型用量"}</Button>
          {tab === "users" && query.cursor && <Button size="sm" variant="outline" onClick={() => update({cursor:undefined})}>返回排行首页</Button>}</div>}
        {data && (tab === "users" ? <Ranking data={data} query={query} update={update} paging={paging} refresh={refresh} loading={loading} /> :
          <><ModelMetrics data={data} overview /><ModelBreakdown data={data} compact /></>)}
        {tab === "overview" && <>
          {content.loading && !content.data && <DeferredLoading><p role="status">正在读取当前内容存量…</p></DeferredLoading>}
          {content.error && <div role="alert" className="flex flex-wrap items-center gap-3 text-destructive">{content.error}<Button size="sm" variant="outline" onClick={content.refresh}>重试内容存量</Button></div>}
          {content.data && <><ContentMetrics data={content.data} overview /><ContentBreakdown data={content.data} compact /></>}
        </>}
      </TabsContent>
    </Tabs>
  </section>;
}
export function AccountStatistics({row}: {row: Row}) {
  const [query] = useQuery();
  const [tab, setTab] = useState("summary");
  const filters = filterSearch(query);
  const params = tab === "content" ? new URLSearchParams({include:"content"}) : new URLSearchParams(filters);
  const {data,loading,error,refresh} = useBillingRead("product/accounts/" + encodeURIComponent(str(row.id)) + "/data-statistics?" + params);
  const window = object(data?.window);
  return <Tabs value={tab} onValueChange={setTab}><TabsList aria-label="账号统计视图"><TabsTrigger value="summary">概览</TabsTrigger>
    <TabsTrigger value="model">模型用量</TabsTrigger><TabsTrigger value="content">内容构成</TabsTrigger></TabsList>
    {loading && !data && <DeferredLoading><p role="status">正在读取账号统计…</p></DeferredLoading>}
    {error && <div role="alert" className="grid justify-items-start gap-2"><p>{error}</p><Button size="sm" variant="outline" onClick={refresh}>重试</Button></div>}
    {data && <TabsContent value={tab} className="grid gap-3 pt-2">
      {tab === "content" ? <><ContentMetrics data={data} /><ContentBreakdown data={data} /></> :
        <><ModelMetrics data={data} />
        {tab === "summary" ? <ContentMetrics data={data} /> : <>
          {row.upstream_user_id && <Button size="sm" variant="outline" asChild className="justify-self-start"><Link to="/$module" params={{module:"system-models"}}
            search={{...filters,tenant_id:str(row.tenant_id),user_id:str(row.upstream_user_id),date_from:str(window.date_from),date_to:str(window.date_to)}}>查看系统模型用量</Link></Button>}
          <ModelBreakdown data={data} />
        </>}</>}
    </TabsContent>}
  </Tabs>;
}
