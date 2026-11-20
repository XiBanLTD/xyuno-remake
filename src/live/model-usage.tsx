import { TableText } from "@/components/ui/table";
import { FilterField, DataTable, ListPage, useTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";
import { ListPagination, useUrlListPaging } from "./list-pagination";
import { useLocalListPaging } from "./local-list-paging";
import { MetricLabel } from "./metric-help";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ListEmpty, ListIcon, ListPageHeader, listTable } from "./list-layout";
import { ListToolbar } from "./list-toolbar";
import { object, rows, str, type Row } from "./api";
import { Panel, display } from "./components";
import { useQuery } from "./pages";
import { dateRange, filterSearch, numberText, ModelMetrics, ModelBreakdown } from "./statistics-summary";
import { BillingTabs } from "./billing-tabs";
import {
  channels,
  channelName,
  credits,
  Facts,
  Meter,
  modes,
  priceText,
  states,
  Status,
  useBillingRead,
} from "./billing-display";

const filterKeys = [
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
  billing,
  onApply,
}: {
  query: Record<string, string>;
  apply: (patch: Record<string, string | undefined>) => void;
  billing: boolean;
  onApply?: () => void;
}) {
  const signature = JSON.stringify(textFilters(query));
  const [draft, setDraft] = useState<Record<string, string>>(() => textFilters(query));
  useEffect(() => {
    setDraft(JSON.parse(signature));
  }, [signature]);
  const change = (key: string, value: string) => setDraft((old) => ({ ...old, [key]: value }));
  function field(key: string, label: string, placeholder?: string, type = "text") {
    return (
      <FilterField label={label}>
        <Input
          type={type}
          placeholder={placeholder}
          value={draft[key]}
          min={key === "date_to" ? draft.date_from : undefined}
          max={key === "date_from" ? draft.date_to : undefined}
          onChange={(e) => change(key, e.target.value)}
          className="text-foreground"
        />
      </FilterField>
    );
  }
  function select(key: string, label: string, options: Record<string, string>) {
    return (
      <FilterField label={label}>
        <select
          value={draft[key]}
          onChange={(e) => change(key, e.target.value)}
          className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
        >
          <option value="">全部</option>
          {Object.entries(options).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </FilterField>
    );
  }
  return (
    <form
      className="grid min-w-0 flex-[1_1_28rem] grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] items-center gap-3"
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
      {select("channel", "接入渠道", channels)}
      {field("user_id", "用户 UID", "用户 UID")}
      {field("tenant_id", "租户", "租户 ID")}
      {field("date_from", "开始日期（北京时间）", undefined, "date")}
      {field("date_to", "结束日期（北京时间）", undefined, "date")}
      {field("request_id", "请求编号", "完整请求编号")}
      {select("status", "结算状态", states)}
      <div className="flex min-h-9 items-center gap-2">
        <Button size="sm">查询</Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => {
            const empty = textFilters(billing ? {} : dateRange(7));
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
function UsageScope({ query, apply }: {
  query: Record<string, string>;
  apply: (patch: Record<string, string | undefined>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const active = [
    ["model", "模型"], ["channel", "渠道"], ["user_id", "用户"], ["tenant_id", "租户"],
    ["request_id", "请求"], ["status", "结算状态"],
  ].filter(([key]) => query[key]);
  return (
    <section className="min-w-0 rounded-xl border bg-card px-4 py-3" aria-label="用量查询范围">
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
        </div>
      </div>
      {active.length > 0 && <ul aria-label="已应用的筛选" className="mt-2 flex flex-wrap gap-1.5">
        {active.map(([key, name]) => <li key={key} className="max-w-full break-all rounded-md bg-accent px-2 py-1 text-xs text-accent-foreground">
          {name} · {key === "channel" ? channelName(query[key]) : key === "status" ? states[query[key]] : query[key]}
        </li>)}
      </ul>}
      {expanded && <div id="usage-filters" className="mt-3 border-t pt-3">
        <FilterForm query={query} apply={apply} billing={false} onApply={() => setExpanded(false)} />
      </div>}
    </section>
  );
}

function requestColumns(billing: boolean, query: Record<string, string>,
  selectUser: (patch: Record<string, string | undefined>) => void): DataColumn<Row>[] {
  const result: DataColumn<Row>[] = [
    { id: "request", header: "请求 / 时间", cell: row => <span className="inline-flex items-baseline gap-2">
      <Link to="/$module" params={{module:"billing"}}
        search={{...query, usage_id:str(row.id), source:billing ? "billing" : "model-usage"}}
        className={billing ? "font-medium text-primary hover:underline" : "font-mono text-xs font-medium text-primary hover:underline"}>
        <TableText interactive className="max-w-40">{str(row.request_id)}</TableText>
      </Link>
      <small className="tabular-nums text-muted-foreground">{display(row.created_at, "created_at")}</small>
    </span> },
    { id: "model", header: billing ? "公开模型" : "模型 / 渠道", cell: row =>
      <TableText><span className="font-medium">{str(row.model)}</span>
        {!billing && <small className="text-muted-foreground"> · {channelName(row.channel)}</small>}
      </TableText> },
  ];
  if (billing) result.push({ id: "channel", header: "接入渠道", cell: row => channelName(row.channel) });
  result.push({ id: "user", header: "用户 / 租户", cell: row => {
    const uid = str(row.user_id), tenant = str(row.tenant_id);
    return billing ? <TableText>{uid} · {tenant}</TableText> : <span className="inline-flex items-baseline gap-2">
      <button className="cursor-pointer text-start hover:text-primary hover:underline" aria-label={"筛选用户 " + uid}
        onClick={() => selectUser({user_id:uid,tenant_id:tenant,cursor:undefined})}><TableText interactive className="max-w-32">{uid}</TableText></button>
      <small className="text-muted-foreground"><TableText className="max-w-24">{tenant}</TableText></small>
    </span>;
  } });
  if (billing) {
    for (const [id, label] of [["reserved", "预留（积分）"], ["charged", "实扣（积分）"], ["released", "已退回（积分）"]]) {
      result.push({ id, label, header: <MetricLabel label={label} />, cell: row => credits(row[id]) });
    }
  } else {
    for (const [id, label] of [["prompt_tokens", "输入 Token"], ["completion_tokens", "输出 Token"]]) {
      result.push({ id, label, header: <MetricLabel label={label} />, headerClassName: "text-right", cellClassName: "text-right tabular-nums",
        cell: row => numberText(object(row.usage)[id]) });
    }
    result.push({ id: "charged", label: "实扣（积分）", header: <MetricLabel label="实扣（积分）" />, headerClassName: "text-right", cellClassName: "text-right tabular-nums",
      cell: row => <>{credits(row.charged)}<small className="ms-2 text-muted-foreground">{modes[str(row.mode)] || "未记录"}</small></> });
  }
  return [...result, { id: "status", label: "结算状态", header: <MetricLabel label="结算状态" />, cell: row => <Status value={row.status} /> }];
}

export function ModelUsagePage({ billing = false }: { billing?: boolean }) {
  const [query, setQuery] = useQuery();
  const detail = billing && !!query.usage_id;
  const period = dateRange(7, query.date_to && /^\d{4}-\d{2}-\d{2}$/.test(query.date_to) && Number.isFinite(Date.parse(query.date_to))
    ? new Date(query.date_to + "T00:00:00Z") : undefined);
  const effectiveQuery = billing ? query : {...period, ...query, date_from:query.date_from || period.date_from, date_to:query.date_to || period.date_to};
  const paging = useUrlListPaging(JSON.stringify([billing, ...filterKeys.map(k => effectiveQuery[k])]), query, setQuery, 30);
  const params = new URLSearchParams();
  if (detail) params.set("usage_id", query.usage_id);
  else {
    for (const key of filterKeys) if (effectiveQuery[key]) params.set(key, effectiveQuery[key]);
    params.set("limit", String(paging.pageSize));
    if (paging.cursor) params.set("cursor", paging.cursor);
  }
  const { data, loading, error, refresh } = useBillingRead(
    "product/" + (detail ? "billing/request" : "model-usage") + "?" + params,
  );
  const summaryParams = new URLSearchParams(params);
  summaryParams.delete("cursor");
  summaryParams.delete("limit");
  const summary = useBillingRead(billing ? "" : "product/model-usage/summary?" + summaryParams);
  const prefs = useTableColumns("business", billing ? "billing-requests" : "model-usage", requestColumns(billing, effectiveQuery, setQuery));
  if (detail)
    return <RequestDetail query={query} data={data} loading={loading} error={error} refresh={refresh} />;
  return (
    <section className="grid min-w-0 gap-5">
      {!billing && <ListPageHeader
        actions={<>
          <Button size="sm" variant="outline" asChild><Link to="/$module" params={{module:"data-statistics"}}
            search={{...filterSearch(effectiveQuery), view:"users", sort:"total_tokens"}}>用户用量排行</Link></Button>
          <Button size="sm" variant="outline" disabled={loading || summary.loading} onClick={() => {refresh(); summary.refresh();}}>
            <ListIcon name="refresh" />刷新
          </Button>
          {prefs.editor}
        </>}
      />}
      {!billing && <>
        <UsageScope query={effectiveQuery} apply={setQuery} />
        {summary.loading && <p role="status">正在汇总模型用量…</p>}
        {summary.error && <p role="alert" className="text-destructive">{summary.error}</p>}
        {summary.data && <><ModelMetrics data={summary.data} dashboard /><ModelBreakdown data={summary.data} /></>}
      </>}
      <ListPage description={billing ? "按请求核对客户积分的预留、实扣和退回金额。" : undefined}
        tabs={billing && <BillingTabs wallet={false} />}
        filters={billing ? <ListToolbar embedded columnEditor={prefs.editor} refresh={refresh} loading={loading}>
          <FilterForm billing query={effectiveQuery} apply={setQuery} />
        </ListToolbar> : <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight">请求明细</h2>
          {data && <p className="text-xs text-muted-foreground">本页 {rows(data.items).length} 条 · 点击请求编号查看账单</p>}
        </div>}
        pagination={data &&
          <ListPagination page={paging.page} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous} onFirst={paging.first}
        hasNext={!!data.next_cursor} onNext={() => paging.next(str(data.next_cursor))}
        count={rows(data.items).length} total={typeof data.total === "number" ? data.total : undefined} />
        }>
        {loading && <p role="status">正在读取…</p>}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {data &&
          (rows(data.items).length ? (
            <DataTable columns={prefs.visibleColumns} sizing={prefs.sizing} rowOffset={paging.page === undefined ? undefined : (paging.page - 1) * paging.pageSize} rows={rows(data.items)} rowKey={row => str(row.id)} />
          ) : (
            <ListEmpty title={billing ? "暂无符合条件的调用账单" : "暂无符合条件的用量记录"} />
          ))}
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
  const ledger = useLocalListPaging(rows(data?.ledger), query.usage_id || "");
  const fromUsage = query.source === "model-usage" || (!query.source && !query.account_id);
  const back = fromUsage ? "模型用量" : query.account_id ? "账号钱包" : "调用账单";
  const price = object(data?.price),
    usage = object(data?.usage);
  return (
    <section className="grid min-w-0 gap-5">
      <ListPageHeader
        title="单次调用账单"
        description={str(data?.request_id)}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link
                to="/$module"
                params={{ module: fromUsage ? "model-usage" : "billing" }}
                search={{ ...query, source: undefined, usage_id: undefined }}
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
      {loading && <p role="status">正在读取账单…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {data && (
        <>
          <Panel title="请求概况">
            <Facts
              entries={[
                ["公开模型", str(data.model)],
                ["接入渠道", channelName(data.channel)],
                ["结算状态", <Status value={data.status} />],
                ["用户 UID", str(data.user_id)],
                ["租户", str(data.tenant_id)],
                ["请求时间", display(data.created_at, "created_at")],
                ...(data.purpose ? ([["调用用途", display(data.purpose)]] as [string, string][]) : []),
                ...(data.parent_request_id
                  ? ([["父请求", str(data.parent_request_id)]] as [string, string][])
                  : []),
                ...(data.reason || data.error_code
                  ? [["处理说明", str(data.reason || data.error_code)] as [string, string]]
                  : []),
              ]}
            />
          </Panel>
          <div className="grid min-w-0 gap-4 lg:grid-cols-2">
            <Panel title="调用时价格">
              <Facts
                entries={[
                  ["计价方式", modes[str(price.mode)] || "未记录"],
                  ["客户售价", priceText(price)],
                  ["单次上限（积分）", price.mode === "free" ? "—" : credits(price.max_charge)],
                  ["价格版本", str(price.revision ?? "—")],
                ]}
              />
            </Panel>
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
          <Panel title="积分流水">
            <p className="mb-4 text-sm font-medium tabular-nums">
              预留 {credits(data.reserved)} · 实扣 {credits(data.charged)} · 已退回可用积分{" "}
              {credits(data.released)}
            </p>
            <div className={listTable}>
              <Table>
                <TableHeader>
                  <TableRow>
                    {["时间", "操作", "余额变动（积分）", "预留变动（积分）"].map((h) => (
                      <TableHead key={h}><MetricLabel label={h} /></TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ledger.items.map((row) => (
                    <TableRow key={str(row.kind)}>
                      <TableCell>{display(row.created_at, "created_at")}</TableCell>
                      <TableCell>
                        {{ reserve: "预留", settle: "结算", release: "释放" }[str(row.kind)] || str(row.kind)}
                      </TableCell>
                      <TableCell>{credits(row.amount)}</TableCell>
                      <TableCell>{credits(row.held_change)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <ListPagination {...ledger.pagination} count={ledger.items.length} />
          </Panel>
        </>
      )}
    </section>
  );
}
