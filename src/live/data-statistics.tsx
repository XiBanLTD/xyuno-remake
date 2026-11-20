import { TableText } from "@/components/ui/table";
import { ListPagination, useUrlListPaging } from "./list-pagination";
import { MetricLabel } from "./metric-help";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { FilterField, DataTable, ListPage, useTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";
import { object, rows, str, type Row } from "./api";
import { channels, useBillingRead } from "./billing-display";
import { display } from "./components";
import { ListToolbar } from "./list-toolbar";
import { ListEmpty } from "./list-layout";
import { useQuery } from "./pages";
import { Bytes, ContentBreakdown, ContentMetrics, dateRange, filterSearch, ModelBreakdown, ModelMetrics, numberText, percent } from "./statistics-summary";

const sortLabels: Record<string,string> = {total_tokens: "期间已知 Token", total_bytes: "当前内容逻辑量", asset_bytes: "去重附件量", message_count: "当前消息数", work_count: "当前作品数"};
const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground";

function Filters({query, onApply, contentOnly}: {query: Record<string,string>; onApply: (patch: Record<string,string | undefined>) => void; contentOnly: boolean}) {
  const applied = {...dateRange(7), model:"", channel:"", tenant_id:"", ...filterSearch(query)};
  const [draft, setDraft] = useState(applied);
  const [open, setOpen] = useState(false);
  const change = (field: string, value: string) => setDraft(prev => ({...prev, [field]: value}));
  const scope = [
    applied.tenant_id && `租户 ${applied.tenant_id}`,
    !contentOnly && query.user_id && `用户 ${query.user_id}`,
    !contentOnly && applied.model && `模型 ${applied.model}`,
    !contentOnly && applied.channel && channels[applied.channel],
  ].filter(Boolean).join(" · ");
  function field(key: "model" | "tenant_id" | "date_from" | "date_to", label: string, date = false) {
    return <FilterField label={label}><Input type={date ? "date" : "text"} value={draft[key]} className="min-w-0 text-foreground" placeholder={date ? undefined : "全部"}
        required={date} min={key === "date_to" ? draft.date_from : undefined} max={key === "date_from" ? draft.date_to : undefined}
        onChange={e => change(key, e.target.value)} /></FilterField>;
  }
  const submit = () => {
    const values = contentOnly ? {tenant_id: draft.tenant_id} : draft;
    onApply(Object.fromEntries(Object.entries(values).map(([k,v]) => [k, v.trim() || undefined])));
    setOpen(false);
  };
  return <section aria-label="统计筛选" className="min-w-0 rounded-xl border bg-card">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{contentOnly ? "内容范围" : "用量周期"}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {contentOnly ? scope || "全部租户" : applied.date_from + " 至 " + applied.date_to + "（北京时间）"}
        </span>
        {!contentOnly && scope && <span className="break-all text-xs text-muted-foreground">{scope}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {!contentOnly && [1,7,30].map(days => {
          const range = dateRange(days);
          const selected = applied.date_from === range.date_from && applied.date_to === range.date_to;
          return <Button key={days} type="button" aria-pressed={selected} size="sm" variant={selected ? "secondary" : "ghost"}
            onClick={() => onApply(range)}>{days === 1 ? "今日" : `近 ${days} 日`}</Button>;
        })}
        <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起筛选" : "筛选"}</Button>
      </div>
    </div>
    {open && <form className="flex flex-wrap items-end gap-3 border-t bg-muted/15 p-4"
      onSubmit={e => {e.preventDefault(); submit();}}>
      <div className={"grid w-full min-w-0 gap-3 " + (contentOnly ? "sm:w-64" : "grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] lg:flex-1")}>
        {field("tenant_id","所属租户")}
        {!contentOnly && <>{field("date_from","开始日期（北京时间）",true)}{field("date_to","结束日期（北京时间）",true)}
        {field("model","公开模型")}<FilterField label="接入渠道"><select className={selectClass} value={draft.channel} onChange={e => change("channel", e.target.value)}>
            <option value="">全部</option>{Object.entries(channels).map(([key,name])=><option key={key} value={key}>{name}</option>)}
          </select>
        </FilterField></>}
      </div>
      <div className="flex h-9 items-center gap-1">
        <Button size="sm">查询</Button><Button type="button" size="sm" variant="ghost" onClick={() => {
          setDraft({...dateRange(7),model:"",channel:"",tenant_id:""});
          onApply({tenant_id:undefined, ...(!contentOnly && {date_from:undefined,date_to:undefined,model:undefined,channel:undefined,user_id:undefined})});
          setOpen(false);
        }}>重置</Button>
      </div>
    </form>}
  </section>;
}
function Ranking({data,query,update,paging,refresh}: {refresh: () => void; paging: ReturnType<typeof useUrlListPaging>; data: Row; query: Record<string,string>; update: (patch: Record<string,string|undefined>)=>void}) {
  const items = rows(data.items);
  const filters = {...filterSearch(query), date_from:str(object(data.window).date_from), date_to:str(object(data.window).date_to)};
  const account: DataColumn<Row> = { id: "user", header: "用户 / 租户", cell: row => {
    const id = str(row.account_id), tenant = str(row.tenant_id), uid = str(row.user_id);
    return <>
      {id ? <Link className="font-medium text-primary hover:underline" to="/$module" params={{module:"accounts"}}
        search={{...filters, tenant_id:tenant, record:id, view:"statistics"}}><TableText interactive>{str(row.account_name) || id}</TableText></Link> :
        <Link className="font-medium text-primary hover:underline" to="/$module" params={{module:"model-usage"}}
          search={{...filters,tenant_id:tenant,user_id:uid}}><TableText interactive>{uid} · 未关联账号</TableText></Link>}
      <small className="ms-2 text-muted-foreground"><TableText>{tenant}{row.product_status ? " · " + display(row.product_status) : ""}</TableText></small>
    </>;
  } };
  const metric = (id: string, label: string, cell: DataColumn<Row>["cell"]): DataColumn<Row> => ({
    id, label, header: <MetricLabel label={label} />, cell, headerClassName: "text-right", cellClassName: "text-right",
  });
  const columns = [
    account,
    metric("requests", "请求数", row => numberText(row.request_count)),
    metric("token_io", "输入 / 输出 Token", row => numberText(row.input_tokens) + " / " + numberText(row.output_tokens)),
    metric("total_tokens", "已知 Token", row => numberText(row.total_tokens)),
    metric("coverage", "完整覆盖率", row => percent(row.coverage_pct)),
    metric("average", "单次平均 Token", row => numberText(row.tokens_per_request)),
    metric("content", "消息 / 作品", row => row.account_id ? numberText(row.message_count) + " / " + numberText(row.work_count) : "未关联"),
    metric("bytes", "内容逻辑量", row => row.account_id ? <Bytes value={row.total_bytes} /> : "未关联"),
    metric("assets", "去重附件量", row => row.account_id ? <Bytes value={row.asset_bytes} /> : "未关联"),
    metric("last_request", "最近模型请求", row => display(row.last_request_at, "updated_at")),
  ];
  const prefs = useTableColumns("business", "statistics-users", columns);
  return <ListPage filters={<ListToolbar embedded refresh={refresh} columnEditor={prefs.editor}>
    <div className="flex flex-wrap items-center gap-3"><h2 className="font-semibold">用户排行</h2>
      <FilterField label="排序指标">
        <select className={selectClass} value={query.sort || "total_tokens"} onChange={e => update({sort:e.target.value,cursor:undefined})}>
        {Object.entries(sortLabels).map(([key,name])=><option key={key} value={key}>{name}（降序）</option>)}</select></FilterField>
    </div></ListToolbar>}
    pagination={<ListPagination page={paging.page} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous} onFirst={paging.first}
        hasNext={!!data.next_cursor} onNext={() => paging.next(str(data.next_cursor))}
        count={items.length} total={typeof data.total === "number" ? data.total : undefined} summary={data.as_of && "统计截至 " + display(data.as_of,"updated_at")} />}>
    {data.ready === false ? <ListEmpty title="历史内容回填中" description="回填完成后显示完整排行。" /> :
      !items.length ? <ListEmpty title="暂无符合条件的用户" /> :
      <DataTable rows={items} columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={paging.page === undefined ? undefined : (paging.page - 1) * paging.pageSize} rowKey={r => JSON.stringify([r.tenant_id, r.account_id, r.user_id])} />}
  </ListPage>;
}
export function DataStatisticsPage() {
  const [query, update] = useQuery();
  const tab = ["users","content"].includes(query.view) ? query.view : "overview";
  const params = tab === "content" ? new URLSearchParams({include:"content"}) : new URLSearchParams(filterSearch(query));
  if (tab === "content" && query.tenant_id) params.set("tenant_id", query.tenant_id);
  const paging = useUrlListPaging(JSON.stringify([tab, query.sort, params.toString()]), query, update);
  if (tab === "users") {
    params.set("limit",String(paging.pageSize));
    if (query.sort) params.set("sort",query.sort);
    if (paging.cursor) params.set("cursor",paging.cursor);
  }
  const {data, loading, error, refresh} = useBillingRead("product/data-statistics/" + (tab === "users" ? "users" : "overview") + "?" + params);
  return <section className="@container min-w-0" aria-label="用户数据统计">
    <Tabs value={tab} onValueChange={view => update({view,cursor:undefined})} className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><TabsList aria-label="用户统计视图"><TabsTrigger value="overview">总览</TabsTrigger><TabsTrigger value="users">用户排行</TabsTrigger><TabsTrigger value="content">内容分布</TabsTrigger></TabsList>
        {(tab !== "users" || !data) && <Button size="sm" variant="outline" disabled={loading} onClick={refresh}>刷新</Button>}
      </div>
      <Filters key={JSON.stringify([tab,filterSearch(query)])} query={query} contentOnly={tab === "content"} onApply={patch => update({...patch,cursor:undefined})} />
      {loading && <p role="status">正在读取统计…</p>}{error && <div role="alert" className="flex items-center gap-3 text-destructive">
        {error}{tab === "users" && query.cursor && <Button size="sm" variant="outline" onClick={() => update({cursor:undefined})}>返回排行首页</Button>}</div>}
      {data && <TabsContent value={tab} className="grid min-w-0 gap-4">
        {tab === "users" ? <Ranking data={data} query={query} update={update} paging={paging} refresh={refresh} /> : tab === "content" ? <><ContentMetrics data={data} /><ContentBreakdown data={data} /></> :
          <><div className="grid min-w-0 items-start gap-4 @min-[56rem]:grid-cols-2">
            <ContentMetrics data={data} overview /><ModelMetrics data={data} overview />
          </div><ModelBreakdown data={data}/></>}
      </TabsContent>}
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
    {loading && <p role="status">正在读取账号统计…</p>}
    {error && <div role="alert" className="grid justify-items-start gap-2"><p>{error}</p><Button size="sm" variant="outline" onClick={refresh}>重试</Button></div>}
    {data && <TabsContent value={tab} className="grid gap-3 pt-2">
      {tab === "content" ? <><ContentMetrics data={data} /><ContentBreakdown data={data} /></> :
        <><ModelMetrics data={data} />
        {tab === "summary" ? <ContentMetrics data={data} /> : <>
          {row.upstream_user_id && <Button size="sm" variant="outline" asChild className="justify-self-start"><Link to="/$module" params={{module:"model-usage"}}
            search={{...filters,tenant_id:str(row.tenant_id),user_id:str(row.upstream_user_id),date_from:str(window.date_from),date_to:str(window.date_to)}}>查看请求明细</Link></Button>}
          <ModelBreakdown data={data} />
        </>}</>}
    </TabsContent>}
  </Tabs>;
}
