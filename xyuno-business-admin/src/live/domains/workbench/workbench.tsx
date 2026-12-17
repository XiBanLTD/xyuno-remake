import { WorkOrderReference } from "../workflows/work-order-reference";
import { ChartPanel } from "../../shared/charts/chart-panel";
import { WorkOrderSourceBadge } from "../workflows/badges";
import { useId } from "react";
import { SectionCard } from "../../shared/section-card";
import { DashboardTrend } from "../analytics/dashboard-trend";
import { MetricCard } from "../../shared/metrics/metric-card";

import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { metricDescriptions } from "../../shared/metrics/metric-descriptions";
import { addDays, isDay, resolveRange, shanghaiToday } from "../workload/model";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { object, rows, str, type Row } from "../../infra/api";
import { TodoOverview } from "./operations-board";
import { HeaderAction } from "@/components/layout/header-action";
import { conclusionNames, ReadFeedback, useResource } from "../workflows/shared";
import { useAdmin } from "../../auth/session";
import { usePersonalWorkbench } from "./workbench-messages";
function useWorkbenchSelection() {
  const query = useSearch({ strict: false }) as Record<string, string>;
  const navigate = useNavigate();
  const patch = (values: Record<string, string>) => {
    void navigate({ to: ".", replace: true, search: previous => ({ ...previous, ...values }) });
  };
  return [query, patch] as const;
}
const panel = "min-w-0 rounded-xl border bg-card p-4 text-card-foreground sm:p-5";
const empty = "py-6 text-sm text-muted-foreground";
const kpiCard = "rounded-xl border bg-card";
const trendPresets = [["7d", "7天"], ["30d", "30天"], ["custom", "自定义"]] as const;
type TrendPreset = typeof trendPresets[number][0];
const trendSeries = { fields: ["pending", "handled"], periodField: "day", units: "单",
  seriesLabels: { pending: "日末待我处理", handled: "当日已处理" } } as const;
const validDay = (value: string | undefined) => value && Number.isFinite(new Date(value + "T00:00:00Z").getTime()) && isDay(value) ? value : undefined;
/** 7 天沿用工作台快照；30 天和自定义按截至昨日的北京时间日期范围单独读取。 */
function MyTrend({ snapshot }: { snapshot: Row[] }) {
  const yesterday = addDays(shanghaiToday(), -1);
  const [query, patch] = useWorkbenchSelection();
  const preset: TrendPreset = query.wb_trend === "30d" || query.wb_trend === "custom" ? query.wb_trend : "7d";
  const custom = resolveRange(validDay(query.wb_from), validDay(query.wb_to), yesterday);
  const range = preset === "30d" ? { from: addDays(yesterday, -29), to: yesterday } : preset === "custom" ? custom : undefined;
  const ranged = useResource(range ? `product/work-orders/workbench/trend?from=${range.from}&to=${range.to}` : "", true);
  const items = range ? rows(ranged.page?.trend) : snapshot;
  return <ChartPanel title="我的工单趋势" actions={
      <div className="flex flex-wrap items-center gap-2">
        {preset === "custom" && <>
          <DatePicker required label="开始日期" value={custom.from} max={custom.to}
            min={addDays(custom.to, -30)} onChange={from => patch({ wb_from: from, wb_to: custom.to })} />
          <DatePicker required label="结束日期" value={custom.to} min={custom.from}
            max={addDays(custom.from, 30) < yesterday ? addDays(custom.from, 30) : yesterday} onChange={to => patch({ wb_from: custom.from, wb_to: to })} />
        </>}
        <div className="board-periods" role="group" aria-label="时间范围">
          {trendPresets.map(([value, label]) => <button key={value} type="button" aria-pressed={preset === value}
            onClick={() => patch({ wb_trend: value })}>{label}</button>)}
        </div>
      </div>}>
    {range && ranged.error ? <ReadFeedback error={ranged.error} refresh={ranged.refresh} />
      : range && !ranged.page ? <p role="status" className="grid min-h-32 place-items-center text-sm text-muted-foreground">正在读取趋势…</p>
      : <DashboardTrend panel items={items} detail={false} {...trendSeries} fields={[...trendSeries.fields]} barFields={["handled"]} />}
  </ChartPanel>;
}
function WorkloadStats({ data }: { data: Row }) {
  const readingId = useId();
  const yesterday = object(data.yesterday);
  const yesterdayDate = validDay(str(yesterday.date));
  const metrics = [
    { label: "待我处理", value: data.mine_count, lead: true, search: { queue: "mine" } },
    { label: "我可领取", value: data.available_count, search: { queue: "available" } },
    { label: "昨日已处理", value: yesterday.handled, search: yesterdayDate ? { queue: "handled", activity_date: yesterdayDate } : undefined },
    { label: "昨日已审核", value: yesterday.reviewed, search: yesterdayDate ? { queue: "reviewed", activity_date: yesterdayDate } : undefined },
  ];
  return <section aria-label="我的工单统计" className={kpiCard}>
    <dl className="grid grid-cols-2 sm:grid-cols-4">
      {metrics.map(({ label, value, lead, search }, i) => <MetricCard key={label} label={label}
        className={"relative min-w-0 px-4 py-3 sm:px-5" + (i % 2 ? " border-l" : "") + (i === 2 ? " sm:border-l" : "") + (i > 1 ? " border-t sm:border-t-0" : "")}
        titleClassName="text-sm text-muted-foreground [&_button]:relative [&_button]:z-10"
        valueClassName={"mt-1 text-3xl font-semibold tracking-tight tabular-nums" + (lead ? " text-primary" : "")}
        value={value != null && search ? <Link to="/$module" params={{ module: "work-orders" }} search={search}
          aria-label={`查看${label}工单`} aria-describedby={`${readingId}-${i}`} className="group inline-flex flex-wrap items-baseline gap-x-2 rounded-sm hover:text-primary after:absolute after:inset-0 after:rounded-lg hover:after:bg-primary/5 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring focus-visible:after:outline-offset-[-2px]">
          <span id={`${readingId}-${i}`}>{str(value)}</span><span className="text-xs font-normal tracking-normal text-muted-foreground group-hover:text-primary">查看工单</span>
        </Link> : value == null ? "—" : str(value)} />)}
    </dl>
  </section>;
}
const labels: Record<string, string> = {
  claim: "领取工单", assign: "转派工单", check: "确认检查项",
  check_issue: "标记检查问题", check_resolved: "解决检查问题", decide: "提交审核决定",
};
const stamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});
function Time({ value }: { value: string }) {
  if (!value.trim() || !Number.isFinite(new Date(value).getTime())) return <span className="shrink-0 text-xs text-muted-foreground">—</span>;
  return <time dateTime={value} className="shrink-0 text-xs tabular-nums text-muted-foreground">{stamp.format(new Date(value))}</time>;
}
function orderTitle(title: unknown, id: string) {
  return str(title).trim() || "工单 #" + id.slice(0, 8);
}
function WorkQueue({ data }: { data: Row }) {
  const [query, patch] = useWorkbenchSelection();
  const queue = query.wb_queue === "available" ? "available" : "mine";
  const items = rows(data[queue]);
  return <SectionCard title="我的工单" actions={<>
    <div className="inline-flex items-center gap-1 rounded-lg bg-muted p-1" role="group" aria-label="工单队列">
      {(["mine", "available"] as const).map(key => <Button key={key} size="sm" variant="ghost"
        className={"h-7 gap-1.5 px-2 text-xs" + (key === queue ? " bg-background text-foreground shadow-sm hover:bg-background" : " text-muted-foreground")}
        aria-pressed={key === queue} onClick={() => patch({ wb_queue: key })}>
        {key === "mine" ? "待我处理" : "我可领取"} <span className="tabular-nums">{data[key + "_count"] == null ? "—" : str(data[key + "_count"])}</span>
      </Button>)}
    </div>
    <Link to="/$module" params={{ module: "work-orders" }} search={{ queue }} className="whitespace-nowrap text-sm text-primary hover:underline">查看全部</Link>
  </>}>
    {items.length ? <ul className="divide-y">{items.map(item => {
      const id = str(item.id);
      const source = str(item.source);
      return <li key={id}><WorkOrderReference id={id} queue={queue}
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded py-2.5">
        <span className="min-w-0 basis-full break-words text-sm font-medium sm:basis-0 sm:flex-1" title={orderTitle(item.display_title, id)}>{orderTitle(item.display_title, id)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-3">
          <WorkOrderSourceBadge value={source} />
          <span className="text-right sm:min-w-[5rem]"><Time value={str(item.created_at)} /></span>
        </span>
        {item.approved_at && <span className="basis-full text-xs text-muted-foreground">通过时间：{Number.isFinite(new Date(str(item.approved_at)).getTime()) ? new Date(str(item.approved_at)).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"}) : "—"}</span>}
      </WorkOrderReference></li>;
    })}</ul> : <p className={empty}>{queue === "mine" ? "当前没有分配给你的待处理工单。" : "当前没有你可以领取的工单。"}</p>}
  </SectionCard>;
}
function EventList({ title, items, noEvents }: { title: string; items: Row[]; noEvents: string }) {
  return <section aria-label={title} className={panel + " flex flex-col"}>
    <h2 className="text-lg font-semibold">{title}</h2>
    {items.length ? <ul className="mt-2 divide-y">{items.map((item, index) => {
      const id = str(item.order_id), event = str(item.event);
      const conclusion = str(item.conclusion);
      const label = (event === "decide" && conclusionNames[conclusion]) || labels[event];
      // 事件颜色：通过=绿，拒绝/举报成立=红，领取/转派=灰，未知=琥珀
      const dotColor = event === "decide"
        ? (conclusion === "approved" ? "bg-primary" : conclusion === "rejected" || conclusion === "upheld" ? "bg-destructive" : "bg-warning")
        : event === "failed" ? "bg-destructive"
        : event === "unknown" ? "bg-warning"
        : "bg-muted-foreground";
      return <li key={id + ":" + index}><WorkOrderReference id={id}
        className="flex items-center gap-3 rounded py-2.5">
        <span className={"size-2 rounded-full flex-none " + dotColor} />
        <span className="min-w-0 flex-1 grid gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{label}</span>
            <Time value={str(item.at)} />
          </span>
          <span className="truncate text-sm text-muted-foreground">{orderTitle(item.title, id)}</span>
        </span>
      </WorkOrderReference></li>;
    })}</ul> : <p className={empty}>{noEvents}</p>}
  </section>;
}
const activityMetrics = [["assigned", "新分配给我"], ["claimed", "我主动领取"], ["handled", "我已处理"], ["reviewed", "我已审核"]];
const outcomes = [
  ["approved", "通过", "bg-primary"], ["rejected", "拒绝", "bg-destructive"],
  ["upheld", "举报成立", "bg-warning"], ["dismissed", "举报不成立", "bg-muted-foreground"],
] as const;
function Yesterday({ data }: { data: Row }) {
  const known = outcomes.every(([key]) => typeof data[key] === "number");
  const total = known ? outcomes.reduce((sum, [key]) => sum + Number(data[key]), 0) : undefined;
  return <section aria-label="昨日工作记录" className={panel + " @container"}>
    <h2 className="text-lg font-semibold">昨日工作记录</h2>
    <dl className="mt-4 grid grid-cols-2 gap-3 @min-[26rem]:grid-cols-4">{activityMetrics.map(([key, name]) =>
      <div key={key} title={metricDescriptions[name]} className="min-w-0 rounded-lg bg-muted/50 px-3 py-2.5">
        <dt className="truncate text-xs text-muted-foreground">{name}</dt>
        <dd className="mt-1 text-xl font-semibold tabular-nums">{data[key] == null ? "—" : str(data[key])}</dd>
      </div>)}</dl>
    <div className="mt-5 mb-2 flex items-baseline justify-between gap-2">
      <h3 className="text-sm font-semibold">审核结论</h3>
      <span className="text-xs text-muted-foreground tabular-nums">共 {total ?? "—"} 单</span>
    </div>
    <div role="img" className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted"
      aria-label={outcomes.map(([key, name]) => name + " " + (data[key] == null ? "—" : str(data[key]))).join("，")}>
      {!!total && outcomes.map(([key, , color]) => Number(data[key]) > 0 &&
        <i key={key} className={color} style={{ flex: Number(data[key]) }} />)}
    </div>
    <dl className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">{outcomes.map(([key, name, color]) =>
      <div key={key} className="flex items-center gap-1.5" title={`昨天本人提交“${name}”结论的工单数，按工单去重。`}>
        <i aria-hidden="true" className={"size-2 rounded-[2px] " + color} />
        <dt className="text-muted-foreground">{name}</dt>
        <dd className="font-semibold tabular-nums">{data[key] == null ? "—" : str(data[key])}</dd>
      </div>)}</dl>
    <p className="mt-4 text-xs leading-relaxed text-muted-foreground">按工单去重。处理包括检查工单或提交审核决定，审核仅计提交决定。工单查看次数暂未记录。</p>
  </section>;
}
export function Workbench() {
  const { profile } = useAdmin();
  const userName = str(profile.name) || str(profile.username);
  const { resource: { page, error, refresh, loading: pageLoading } } = usePersonalWorkbench();
  const summary = useResource("product/work-orders/summary", true);
  const operations = useResource("product/overview", true);
  const todoLoading = (!summary.page && !summary.error) || (!operations.page && !operations.error);
  const loading = pageLoading || summary.loading || operations.loading;
  function refreshAll() {
    refresh();
    summary.refresh();
    operations.refresh();
  }
  return <>
    <HeaderAction>
      <Button variant="ghost" size="icon" className="size-8 text-muted-foreground" onClick={refreshAll}
        title="刷新工作台" aria-label="刷新工作台" aria-busy={loading} disabled={loading}>
        {/* IconMCP, generic/refresh. */}
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
          strokeLinecap="round" strokeLinejoin="round" className={loading ? "motion-safe:animate-spin" : undefined}>
          <path d="M13.75 8 A5.75 5.75 0 1 1 8 2.25 C9.6 2.25 11.1 2.9 12.25 4 L13.75 5.5" />
          <path d="M13.75 2.25 L13.75 5.5 L10.5 5.5" />
        </svg>
      </Button>
    </HeaderAction>
    {page && <WorkloadStats data={page} />}
    <div className="grid items-stretch gap-4 lg:grid-cols-2">
      {page && <WorkQueue data={page} />}
      <TodoOverview summary={summary.page} pending={object(operations.page?.pending)}
        loading={todoLoading}
        error={[summary.error, operations.error].filter(Boolean).join(" ")} />
      {page && error && <ReadFeedback error={error} refresh={refresh} />}
      {!page ? <ReadFeedback error={error} refresh={refresh} /> : <>
        <div className="lg:col-span-2"><MyTrend snapshot={rows(page.trend)} /></div>
        <Yesterday data={object(page.yesterday)} />
        <EventList title="我最近的操作" items={rows(page.recent)} noEvents="暂无工单操作记录。" />
      </>}
    </div>
  </>;
}
