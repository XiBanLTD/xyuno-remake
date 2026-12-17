import { PricingAudit, supplierMoney } from "./pricing-audit";
import { modelPricingReturnSearch } from "./model-prices";
import { accountReturnSearch } from "../accounts/account-return";
import { ModelReference } from "./model-reference";
import { getActiveTarget } from "../../infra/target";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { RequestNotification } from "../../shared/lists/request-notification";
import { useTableColumns } from "@/lib/table-columns";
import { Checkbox } from '@/components/ui/checkbox'
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { TableText } from "@/components/ui/table";
import { ProviderIcon, FilterField, DataTable, ListPage, type DataColumn } from "@xinyuzhou/admin-ui";
import { ListPagination, useUrlListPaging } from "../../shared/lists/list-pagination";
import { useLocalListPaging } from "../../shared/lists/local-list-paging";
import { MetricHelp } from "../../shared/metrics/metric-help";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useReportSort, sortReport } from "../../shared/lists/report-sort";
import { ReportTable } from "../../shared/lists/report-table";
import { ListEmpty, ListIcon, ListPageHeader } from "../../shared/lists/list-layout";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { object, rows, str, type Row } from "../../infra/api";
import { Panel } from "../../shared/panel";
import { display } from "../../shared/display";
import { useQuery } from "../../infra/query";
import { dateRange, filterSearch, numberText, ModelMetrics, ModelBreakdown, purposes } from "../analytics/statistics-summary";
import { BillingUser } from "./billing-user";
import { BillingRequestFilters } from "./billing-request-filters";
import { ModelPricesPage } from "./model-prices";
import { ProviderMonitor } from "./provider-monitor";
import { BillingTabs } from "./billing-tabs";
import { channels, channelName, ledgerKinds, credits, Facts, Meter, modes, priceText, states, Status } from "./billing-display";
import { useResourceRead } from "../../infra/resource";

import { apiSort, sortParam, sortableColumns } from "./billing-sort";
const identitySort = { request: "request_id", created_at: "created_at", model: "model" };
const creditSort = { ...identitySort, user: "user_name", reserved: "reserved", charged: "charged", released: "released" };
const tokenSort = { ...identitySort, user: "user_name", prompt_tokens: "prompt_tokens", completion_tokens: "completion_tokens" };
const modelUsageSort = { ...tokenSort, user: "user_id", tenant: "tenant_id", charged: "charged" };
const filterKeys = [
  "pricing_ref",
  "price_revision",
  "tenant_id",
  "user_id",
  "model",
  "channel",
  "request_id",
  "date_from",
  "date_to",
  "status",
] as const;
function textFilters(query: Record<string, string>) {
  return Object.fromEntries(filterKeys.map((key) => [key, query[key] || ""]));
}
function FilterForm({
  query,
  apply,
  onApply,
}: {
  query: Record<string, string>;
  apply: (patch: Record<string, string | undefined>) => void;
  onApply?: () => void;
}) {
  const signature = JSON.stringify(textFilters(query));
  const [draft, setDraft] = useState<Record<string, string>>(() => textFilters(query));
  useEffect(() => {
    setDraft(JSON.parse(signature));
  }, [signature]);
  const change = (key: string, value: string) => setDraft((old) => ({ ...old, [key]: value }));
  function field(key: string, label: string, placeholder?: string) {
    return (
      <FilterField label={label}>
        <Input
          placeholder={placeholder}
          value={draft[key]}
          onChange={(e) => change(key, e.target.value)}
          className="text-foreground"
        />
      </FilterField>
    );
  }
  return (
    <form
      className="flex min-w-0 flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        apply({
          ...Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v.trim() || undefined])),
          cursor: undefined,
        });
        onApply?.();
      }}
    >
      {field("model", "公开模型", "模型 ID")}
      {field("user_id", "用户 UID")}
      {field("tenant_id", "租户", "租户 ID")}
      <DatePicker label="开始日期" value={draft.date_from} max={draft.date_to} onChange={v => change("date_from", v)} />
      <DatePicker label="结束日期" value={draft.date_to} min={draft.date_from} onChange={v => change("date_to", v)} />
      {field("request_id", "请求编号", "完整请求编号")}
      <div className="flex items-center gap-2">
        <Button size="sm">查询</Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => {
            const empty = textFilters(dateRange(7));
            setDraft(empty);
            onApply?.();
            apply({ ...Object.fromEntries(filterKeys.map((k) => [k, undefined])), cursor: undefined });
          }}
        >
          重置
        </Button>
      </div>
    </form>
  );
}
function UsageScope({ query, apply, actions }: {
  actions?: ReactNode;
  query: Record<string, string>;
  apply: (patch: Record<string, string | undefined>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const active = [
    ["model", "模型"], ["channel", "渠道"], ["user_id", "用户"], ["tenant_id", "租户"],
    ["request_id", "请求"], ["status", "结算状态"], ["pricing_ref", "价格引用"], ["price_revision", "价格版本"],
  ].filter(([key]) => query[key]);
  return (
    <section className="min-w-0" aria-label="用量查询范围">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold">统计周期</h2>
          <p className="text-xs tabular-nums text-muted-foreground">{query.date_from} 至 {query.date_to} · 北京时间</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-muted/70 p-0.5" role="group" aria-label="快捷日期">
            {[1, 7, 30].map(days => {
              const period = dateRange(days);
              const selected = query.date_from === period.date_from && query.date_to === period.date_to;
              return <Button key={days} type="button" size="sm" variant="ghost" aria-pressed={selected}
                className="h-7 px-2.5 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                onClick={() => apply({ ...period, cursor: undefined })}>{days === 1 ? "今天" : "近 " + days + " 天"}</Button>;
            })}
          </div>
          <Button size="sm" variant="outline" aria-expanded={expanded} aria-controls="usage-filters"
            onClick={() => setExpanded(open => !open)}>{expanded ? "收起筛选" : "筛选"}{active.length > 0 && " · " + active.length}</Button>
          {actions}
        </div>
      </div>
      {active.length > 0 && <ul aria-label="已应用的筛选" className="mt-2 flex flex-wrap gap-1.5">
        {active.map(([key, name]) => <li key={key} className="max-w-full break-all rounded-md bg-accent px-2 py-1 text-xs text-accent-foreground">
          {name} · {key === "channel" || key === "status" ? query[key].split(",").map(v=>(key==="channel"?channels:states)[v]).join("、") : query[key]}
        </li>)}
      </ul>}
      {expanded && <div id="usage-filters" className="mt-2 border-t pt-2">
        <FilterForm query={query} apply={apply} onApply={() => setExpanded(false)} />
      </div>}
    </section>
  );
}

function requestColumns(query: Record<string, string>,
  selectUser: (patch: Record<string, string | undefined>) => void): DataColumn<Row>[] {
  function facet(key:"status"|"channel",options:Record<string,string>) {
    return {options:Object.entries(options),values:query[key]?.split(",") ?? [],
      onChange:(values:string[])=>selectUser({[key]:values.join(",") || undefined,cursor:undefined})};
  }
  const result: DataColumn<Row>[] = [
    { id: "request", header: "请求编号", defaultWidth: 176, cell: row =>
      <Link to="/$module" params={{module:"billing"}}
        search={{...query, usage_id:str(row.id), source:getActiveTarget().version === "v1" && ["model-usage-list", "model-prices-list"].includes(query.source) ? query.source : "billing"}}
        className="font-medium text-primary hover:underline">
        <TableText interactive className="max-w-40">{str(row.request_id)}</TableText>
      </Link> },
    { id: "created_at", header: "请求时间", defaultWidth: 176,
      cell: row => <span className="tabular-nums">{display(row.created_at, "created_at")}</span> },
    { id: "model", header: "公开模型", cell: row => <TableText>{str(row.model)}</TableText> },
    { id: "channel", header: "接入渠道", filter:facet("channel",channels),cell: row => <span className="inline-flex items-center gap-2"><ProviderIcon vendor={str(row.channel)} size={16} />{channelName(row.channel)}</span> },
  ];
  result.push({ id: "user", header: "用户", defaultWidth: 128, widthPreferenceKey: "user@148", cell: row =>
      <BillingUser name={str(row.user_name) || str(row.user_id)} uid={str(row.user_id)} tenant={str(row.tenant_id)} /> });
  if (query.metric !== "tokens") {
    for (const [id, label] of [["reserved", "预留"], ["charged", "实扣"], ["released", "已退回"]]) {
      result.push({ id, header: label, align: "end", headerAccessory: <MetricHelp label={label + "（积分）"} />, cell: row => credits(row[id]) });
    }
  } else {
    for (const [id, label] of [["prompt_tokens", "输入"], ["completion_tokens", "输出"]]) {
      const metric = label + " Token";
      result.push({ id, header: label, headerAccessory: <MetricHelp label={metric} />, align: "end",
        cell: row => numberText(object(row.usage)[id]) });
    }

  }
  return [...result, { id: "status", label: "结算状态", header: "结算状态", filter:facet("status",states), headerAccessory:<MetricHelp label="结算状态" />, cell: row => <Status value={row.status} /> }];
}

export function ModelUsagePage({ billing = false }: { billing?: boolean }) {
  const [query] = useQuery();
  return <div className="grid gap-3">{query.return_account_id && query.return_account_tenant && <Button variant="outline" asChild className="justify-self-start"><Link to="/$module" params={{module:"accounts"}} search={accountReturnSearch(query)}>返回用户档案</Link></Button>}{billing ? <BillingRequests /> : <SystemModels />}</div>;
}

function SystemModels() {
  const [query, setQuery] = useQuery();
  const view = query.view === "usage" ? "usage" : "access";
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const period = dateRange(7, query.date_to && /^\d{4}-\d{2}-\d{2}$/.test(query.date_to) && Number.isFinite(Date.parse(query.date_to))
    ? new Date(query.date_to + "T00:00:00Z") : undefined);
  const effectiveQuery: Record<string, string> = {...period, ...query, date_from:query.date_from || period.date_from, date_to:query.date_to || period.date_to};
  const params = new URLSearchParams();
  for (const key of filterKeys) if (effectiveQuery[key]) params.set(key, effectiveQuery[key]);
  const summary = useResourceRead("product/model-usage/summary?" + params, true);
  useEffect(() => {
    if (!autoRefresh || summary.loading) return;
    const timer = window.setTimeout(() => { summary.refresh(); setRefreshVersion(value => value + 1); }, 60_000);
    return () => window.clearTimeout(timer);
  }, [autoRefresh, summary.loading, summary.refresh]);
  return <section className="grid min-w-0 grid-cols-1 gap-5">
      <UsageScope query={effectiveQuery} apply={setQuery} actions={<>
        <label className="inline-flex items-center gap-2 text-sm"><Checkbox
          checked={autoRefresh} onCheckedChange={event => setAutoRefresh((event === true))} />每分钟刷新</label>
        {getActiveTarget().version === "v1" && view === "usage" && <Button size="sm" variant="outline" asChild><Link to="/$module" params={{module:"billing"}} search={{...Object.fromEntries(filterKeys.map(key => [key, effectiveQuery[key]])), source:"model-usage-list"}}>查看调用账单</Link></Button>}
        <Button size="sm" variant="outline" asChild><Link to="/$module" params={{module:"data-statistics"}}
          search={{...filterSearch(effectiveQuery), view:"users", sort:"total_tokens"}}>用户用量明细</Link></Button>
        <Button size="sm" variant="outline" disabled={summary.loading} onClick={() => { summary.refresh(); setRefreshVersion(value => value + 1); }}>
          <ListIcon name="refresh" />{summary.loading && summary.data ? "刷新中…" : "刷新"}
        </Button>
      </>} />
        {summary.loading && !summary.data && <DeferredLoading><p role="status">正在汇总模型用量…</p></DeferredLoading>}
        <RequestNotification message={summary.error} retained={!!summary.data} onRetry={summary.refresh}/>
      <Tabs className="min-w-0" value={view} onValueChange={value => setQuery({view: value})}>
        <TabsList aria-label="系统模型视图"><TabsTrigger value="access">模型接入</TabsTrigger><TabsTrigger value="usage">用量分析</TabsTrigger></TabsList>
        <TabsContent className="min-w-0" value="usage">
        {view === "usage" && summary.data && <><ProviderMonitor data={summary.data} channel={query.channel} select={channel => setQuery({channel, cursor: undefined})} /><ModelMetrics data={summary.data} dashboard /><ModelBreakdown data={summary.data} />{getActiveTarget().version === "v1" && <PricingAudit data={summary.data} />}</>}

      </TabsContent><TabsContent className="min-w-0" value="access" forceMount hidden={view !== "access"}><ModelPricesPage onModelDetailChange={record => setQuery({record})} onGuardrailReturn={() => setQuery({feature: undefined})} detailQuery={effectiveQuery} refreshVersion={refreshVersion} embedded summaryPending={summary.loading || !!summary.error} summary={summary.data} channel={query.channel} model={query.model} /></TabsContent></Tabs>
    </section>;
}

function BillingRequests() {
  const [query, setQuery] = useQuery();
  const detail = !!query.usage_id;
  const tokens = query.metric === "tokens";
  const requestSort = tokens ? tokenSort : creditSort;
  function switchMetric(nextTokens: boolean) {
    if (nextTokens === tokens) return;
    const compatible = !query.sort || apiSort(query.sort, nextTokens ? tokenSort : creditSort);
    setQuery({ metric: nextTokens ? "tokens" : undefined,
      ...(compatible ? {} : { sort: undefined, cursor: undefined }) });
  }
  const effectiveQuery = query;
  const queryKeys = [...filterKeys, "user_name"];
  const paging = useUrlListPaging(JSON.stringify([query.sort, ...queryKeys.map(k => effectiveQuery[k])]), query, setQuery);
  const params = new URLSearchParams();
  if (detail) params.set("usage_id", query.usage_id);
  else {
    appendBillingRequestFilters(params, effectiveQuery);
    params.set("limit", String(paging.pageSize));
    const legacyIdSort = /^(user_id|tenant_id):(asc|desc)$/.test(query.sort || "");
    if (apiSort(query.sort,requestSort) || legacyIdSort) params.set("sort", query.sort);
    if (paging.cursor) params.set("cursor", paging.cursor);
  }
  const { data, loading, error, refresh } = useResourceRead(
    "product/" + (detail ? "billing/request" : "model-usage") + "?" + params,
  );
  const prefs = useTableColumns("business", tokens ? "billing-request-tokens" : "billing-requests", sortableColumns(requestColumns(effectiveQuery, setQuery),requestSort));
  if (detail)
    return <RequestDetail query={query} data={data} loading={loading} error={error} refresh={refresh} />;
  return (
    <section className="grid min-w-0 grid-cols-1 gap-5">
      <ListPage
        tabs={<div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <BillingTabs wallet={false} />
          {getActiveTarget().version === "v1" && ["model-usage-list", "model-prices-list"].includes(query.source) &&
            <Button size="sm" variant="outline" asChild>
              <Link to="/$module" params={{module:"system-models"}}
                search={modelPricingReturnSearch(query)}>
                {query.source === "model-prices-list" ? "返回模型售价" : "返回用量分析"}
              </Link>
            </Button>}
        </div>}
        filters={<div className="grid gap-3"><ListToolbar embedded refresh={refresh} loading={loading}>
          <BillingRequestFilters query={effectiveQuery} apply={setQuery} />
        </ListToolbar>
          <div role="group" aria-label="账单指标" className="inline-flex w-fit rounded-lg bg-muted p-0.5">
            {([false, true] as const).map(tokenMode => <Button key={String(tokenMode)} size="sm" variant="ghost"
              aria-pressed={tokens === tokenMode}
              className="h-7 px-3 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
              onClick={() => switchMetric(tokenMode)}>{tokenMode ? "Token" : "积分"}</Button>)}
          </div>
        </div>}
        pagination={data &&
          <ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous} onFirst={paging.first}
        hasNext={!!data.next_cursor} onNext={() => paging.next(str(data.next_cursor))}
        count={rows(data.items).length} total={typeof data.total === "number" ? data.total : undefined} />
        }>
        {loading && !data && <DeferredLoading><p role="status">正在读取…</p></DeferredLoading>}
        <RequestNotification message={error} retained={!!data} onRetry={refresh}/>
        <DataTable columnEditor={prefs.editor} empty={!loading && !error && <ListEmpty title="暂无符合条件的调用账单" />} sorting={{value:apiSort(query.sort,requestSort),onChange:next=>setQuery({sort:sortParam(next,requestSort),cursor:undefined})}} columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={paging.page === undefined ? undefined : (paging.page - 1) * paging.pageSize} rows={rows(data?.items)} rowKey={row => str(row.id)} />
      </ListPage>
    </section>
  );
}
function RequestDetail({
  query,
  data,
  loading,
  error,
  refresh,
}: {
  query: Record<string, string>;
  data?: Row;
  loading: boolean;
  error?: string;
  refresh: () => void;
}) {
  const [selectedKinds,setKinds]=useState<string[]>([]);
  const ledgerSort=useReportSort();
  const visibleEntries=rows(data?.ledger).filter(row=>!selectedKinds.length || selectedKinds.includes(str(row.kind)));
  const ledger = useLocalListPaging(sortReport(visibleEntries,ledgerSort.value,["amount","held_change"]),
    JSON.stringify([query.usage_id, selectedKinds,ledgerSort.value]));
  const fromUsage = query.source === "model-usage" || (!query.source && !query.account_id);
  const fromWallet = query.from_wallet === "1" || (!!query.account_id && query.source !== "model-usage-list");
  const back = fromUsage ? "系统模型" : fromWallet ? "账号钱包" : "调用账单";
  const price = object(data?.price),
    usage = object(data?.usage);
  return (
    <section className="grid min-w-0 grid-cols-1 gap-5">
      <ListPageHeader
        title="单次调用账单"
        description={str(data?.request_id)}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link
                to="/$module"
                params={{ module: fromUsage ? "system-models" : "billing" }}
                search={{ ...query, source: ["model-usage-list", "model-prices-list"].includes(query.source) ? query.source : undefined, usage_id: undefined, from_wallet: undefined, ...(fromWallet ? {view:"wallet"} : {}) }}
              >
                返回{back}
              </Link>
            </Button>
            <Button variant="outline" onClick={refresh} disabled={loading}>
              刷新
            </Button>
          </>
        }
      />
      {loading && !data && <DeferredLoading><p role="status">正在读取账单…</p></DeferredLoading>}
      <RequestNotification message={error} retained={!!data} onRetry={refresh}/>
      {data && (
        <>
          <Panel title="请求概况">
            <Facts
              entries={[
                ["公开模型", str(data.model)],
                ["接入渠道", channelName(data.channel)],
                ...(getActiveTarget().version === "v1" ? [["模型发布版本", data.model_version == null ? "历史版本未知" : `v${str(data.model_version)}`] as [string, string]] : []),
                ["结算状态", <Status value={data.status} />],
                ["用户 UID", str(data.user_id)],
                ["租户", str(data.tenant_id)],
                ["请求时间", display(data.created_at, "created_at")],
                ...(data.purpose ? ([["调用用途", getActiveTarget().version === "v1" ? purposes[str(data.purpose)] || display(data.purpose) : display(data.purpose)]] as [string, string][]) : []),
                ...(data.parent_request_id
                  ? ([["父请求", str(data.parent_request_id)]] as [string, string][])
                  : []),
                ...(data.reason || data.error_code
                  ? [["处理说明", str(data.reason || data.error_code)] as [string, string]]
                  : []),
              ]}
            />
          </Panel>
          <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel title="调用时价格">
              <Facts
                entries={[
                  ["计价方式", modes[str(price.mode)] || "未记录"],
                  ["客户售价", priceText(price)],
                  ["单次上限（积分）", price.mode === "free" ? "—" : credits(price.max_charge)],
                  ["价格版本", str(price.revision ?? "—")],
                  ...(getActiveTarget().version === "v1" ? [] : [["供应商采购成本", "未知"], ["采购成本币种", "未知"]] as [string, string][]),
                  ["调用价格引用", str(price.pricing_ref || data.pricing_ref) || "未记录"],
                  ["模型售价", getActiveTarget().version === "v1" ? <ModelReference id={str(data.model)} search={query}>查看当前模型售价</ModelReference> : <Link to="/$module" params={{module:"system-models"}} search={{view:"access",model:str(data.model)}}>查看当前模型售价</Link>],
                ]}
              />
            </Panel>
            {getActiveTarget().version === "v1" && <Panel title="供应商预估成本"><Facts entries={[["预估成本（货币）", supplierMoney(data.supplier_cost, data.currency)], ["币种", str(data.currency) || "未知"]]} /></Panel>}
            <Panel title="实际用量">
              <Facts
                entries={[
                  ["计费用量", <Meter row={data} />],
                  ["输入 Token", str(usage.prompt_tokens ?? "—")],
                  ["输出 Token", str(usage.completion_tokens ?? "—")],
                  ["输入字符", str(data.input_characters ?? "—")],
                  ["输出字符", str(data.output_characters ?? "—")],
                  ["缓存命中 Token", str(usage.cached_tokens ?? "—")],
                ]}
              />
            </Panel>
          </div>
          <div className="min-w-0 [&>div]:min-w-0"><Panel title="积分流水">
            <p className="mb-4 text-sm font-medium tabular-nums">
              预留 {credits(data.reserved)} · 实扣 {credits(data.charged)} · 已退回可用积分{" "}
              {credits(data.released)}
            </p>
            <div className="min-w-0 max-w-full overflow-x-auto">
            <ReportTable<Row> id="billing-request-ledger" sort={ledgerSort} label="积分流水" rows={ledger.items} rowKey={row=>str(row.id) || [row.kind,row.created_at,row.amount,row.held_change].map(str).join(":")} columns={[
              ...(getActiveTarget().version === "v1" ? [{id:"id",header:"流水编号",cell:(row: Row) => {
                const search = requestLedgerSearch(query, data, row);
                return search ? <Link title="查看对应钱包流水" className="text-primary hover:underline" to="/$module"
                  params={{module:"billing"}} search={search}>{str(row.id)}</Link> : str(row.id || "—");
              }}] : []),
              {id:"created_at",sortable:true,header:"时间",cell:row=>display(row.created_at,"created_at")},
              {id:"kind",header:"操作",filter:{options:["reserve","settle","release"].map(k=>[k,ledgerKinds[k]]),values:selectedKinds,onChange:setKinds},cell:row=>ledgerKinds[str(row.kind)] || str(row.kind)},
              {id:"amount",sortable:true,header:"余额变动（积分）",headerAccessory:<MetricHelp label="余额变动（积分）" />,label:"余额变动（积分）",align:"end",cell:row=>credits(row.amount)},
              {id:"held_change",sortable:true,header:"预留变动（积分）",headerAccessory:<MetricHelp label="预留变动（积分）" />,label:"预留变动（积分）",align:"end",cell:row=>credits(row.held_change)},
            ]} />
            </div>
            <ListPagination {...ledger.pagination} count={ledger.items.length} />
          </Panel></div>
        </>
      )}
    </section>
  );
}

export function requestLedgerSearch(query: Record<string, string>, data: Row, row: Row) {
  if (getActiveTarget().version !== "v1" || !data.account_id || !row.id ||
      !data.id || str(data.id) !== query.usage_id) return undefined;
  return {
    ...query,
    usage_view: query.view,
    view: "wallet",
    usage_id: undefined,
    work_order_id: undefined,
    account_id: str(data.account_id),
    ledger_entry_id: str(row.id),
    from_usage_id: str(data.id),
  };
}

export function appendBillingRequestFilters(params: URLSearchParams, query: Record<string, string | undefined>) {
  for (const key of [...filterKeys, "user_name"]) if (query[key]) params.set(key, query[key]!);
}
