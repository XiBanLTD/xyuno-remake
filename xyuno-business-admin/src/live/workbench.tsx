import { cardScroll } from "@/components/ui/table";
import { DashboardTrend } from "./dashboard-trend";
import { MetricLabel } from "./metric-help";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { object, rows, str, type Row } from "./api";
import { TodoOverview } from "./operations-board";
import { HeaderAction } from "@/components/layout/header-action";
import { conclusionNames, ReadFeedback, sourceNames, useResource } from "./workflows/shared";

import { useAdmin } from "./session";
import { usePersonalWorkbench } from "./workbench-messages";

const panel = "min-w-0 rounded-xl border bg-card p-4 text-card-foreground sm:p-5";
const empty = "py-6 text-sm text-muted-foreground";
function WorkloadStats({ data }: { data: Row }) {
  const yesterday = object(data.yesterday);
  const metrics = [
    { label: "待我处理", value: data.mine_count },
    { label: "我可领取", value: data.available_count },
    { label: "昨日已处理", value: yesterday.handled },
    { label: "昨日已审核", value: yesterday.reviewed },
  ];
  return <dl aria-label="我的工单统计" className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:gap-4">
    {metrics.map(({ label, value }) => <div key={label} className="rounded-xl border bg-card px-4 py-3 sm:px-5">
      <dt className="text-sm text-muted-foreground"><MetricLabel label={label} /></dt>
      <dd className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">{value == null ? "—" : str(value)}</dd>
    </div>)}
  </dl>;
}
const labels: Record<string, string> = {
  claim: "领取工单", assign: "转派工单", check: "确认检查项",
  check_issue: "标记检查问题", check_resolved: "解决检查问题", decide: "提交审核决定",
};
const stamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});
function Time({ value }: { value: string }) {
  return <time dateTime={value} className="shrink-0 text-xs tabular-nums text-muted-foreground">{stamp.format(new Date(value))}</time>;
}
function orderTitle(title: unknown, id: string) {
  return str(title).trim() || "工单 #" + id.slice(0, 8);
}
function WorkQueue({ data }: { data: Row }) {
  const [queue, setQueue] = useState<"mine" | "available">("mine");
  const items = rows(data[queue]);
  return <section aria-label="我的工单" className={panel + " flex flex-col"}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">我的工单</h2>
      <Link to="/$module" params={{ module: "work-orders" }} search={{ queue }} className="text-sm text-primary hover:underline">查看全部</Link>
    </header>
    <div className="my-3 flex flex-wrap gap-2" role="group" aria-label="工单队列">
      {(["mine", "available"] as const).map(key => <Button key={key} size="sm" variant={key === queue ? "default" : "outline"}
        aria-pressed={key === queue} onClick={() => setQueue(key)}>
        {key === "mine" ? "待我处理" : "我可领取"} <span className="tabular-nums">{str(data[key + "_count"])}</span>
      </Button>)}
    </div>
    {items.length ? <ul className={cardScroll + " divide-y lg:h-0 lg:flex-1"}>{items.map(item => {
      const id = str(item.id);
      return <li key={id}><Link to="/$module" params={{ module: "work-orders" }} search={{ queue, record: id }}
        className="flex min-w-0 items-center justify-between gap-3 rounded py-2.5 hover:bg-muted/50 focus-visible:outline-primary">
        <span className="grid min-w-0 gap-1"><span className="truncate text-sm font-medium">{orderTitle(item.display_title, id)}</span>
          <span className="text-xs text-muted-foreground">{sourceNames[str(item.source)]}</span>
          <span className="text-xs text-muted-foreground">通过时间：{item.approved_at ? new Date(str(item.approved_at)).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"}) : "-"}</span></span>
        <Time value={str(item.created_at)} />
      </Link></li>;
    })}</ul> : <p className={empty}>{queue === "mine" ? "当前没有分配给你的待处理工单。" : "当前没有你可以领取的工单。"}</p>}
  </section>;
}
function EventList({ title, items, noEvents }: { title: string; items: Row[]; noEvents: string }) {
  return <section aria-label={title} className={panel + " flex flex-col"}>
    <h2 className="text-lg font-semibold">{title}</h2>
    {items.length ? <ul className={cardScroll + " mt-2 divide-y lg:h-0 lg:flex-1"}>{items.map((item, index) => {
      const id = str(item.order_id), event = str(item.event);
      const label = (event === "decide" && conclusionNames[str(item.conclusion)]) || labels[event];
      return <li key={id + ":" + index}><Link to="/$module" params={{ module: "work-orders" }} search={{ record: id }}
        className="grid min-w-0 gap-1 rounded py-2.5 hover:bg-muted/50 focus-visible:outline-primary">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className={"text-sm font-medium" + (event === "failed" || event === "unknown" ? " text-destructive" : "")}>{label}</span>
          <Time value={str(item.at)} /></span>
        <span className="truncate text-sm text-muted-foreground">{orderTitle(item.title, id)}</span>
      </Link></li>;
    })}</ul> : <p className={empty}>{noEvents}</p>}
  </section>;
}
const activityMetrics = [["assigned", "新分配给我"], ["claimed", "我主动领取"], ["handled", "我已处理"], ["reviewed", "我已审核"]];
const outcomes = [["approved", "通过"], ["rejected", "拒绝"], ["upheld", "举报成立"], ["dismissed", "举报不成立"]];
function Yesterday({ data }: { data: Row }) {
  return <section aria-label="昨日工作记录" className={panel}>
    <header className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-semibold">昨日工作记录</h2>
      <span className="text-xs text-muted-foreground">{str(data.date)} · 北京时间</span>
    </header>
    <dl className="my-4 grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4">{activityMetrics.map(([key, name]) =>
      <div key={key}><dt className="text-sm text-muted-foreground"><MetricLabel label={name} /></dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums">{data[key] == null ? "—" : str(data[key])}</dd></div>)}</dl>
    <h3 className="border-t pt-3 text-sm font-medium">审核结论</h3>
    <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-sm">{outcomes.map(([key, name]) =>
      <div className="flex gap-1.5" key={key}><dt className="text-muted-foreground"><MetricLabel label={name} description={`昨天本人提交“${name}”结论的工单数，按工单去重。`} /></dt>
        <dd className="font-medium tabular-nums">{data[key] == null ? "—" : str(data[key])}</dd></div>)}</dl>
    <p className="mt-4 text-xs leading-relaxed text-muted-foreground">按工单去重。处理包括检查工单或提交审核决定，审核仅计提交决定。工单查看次数暂未记录。</p>
  </section>;
}
export function Workbench() {
  const { profile } = useAdmin();
  const userName = str(profile.name) || str(profile.username);
  const { resource: { page, error, refresh, loading: pageLoading } } = usePersonalWorkbench();
  const summary = useResource("product/work-orders/summary");
  const operations = useResource("product/overview");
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
    <div className="grid gap-4 lg:grid-cols-2 lg:auto-rows-[20rem] lg:[&>section]:min-h-0 lg:[&>section]:overflow-y-auto">
      <TodoOverview summary={summary.page} pending={object(operations.page?.pending)}
        loading={todoLoading}
        error={[summary.error, operations.error].filter(Boolean).join(" ")} />
      {page && error && <ReadFeedback error={error} refresh={refresh} />}
      {!page ? <ReadFeedback error={error} refresh={refresh} /> : <>
        <WorkQueue data={page} />
        <Yesterday data={object(page.yesterday)} />
        <EventList title="我最近的操作" items={rows(page.recent)} noEvents="暂无工单操作记录。" />
      </>}
    </div>
    {page && <section aria-label="我的工单趋势" className={panel}>
      <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">我的工单趋势</h2>
        <span className="text-sm text-muted-foreground">当前用户{userName && " · " + userName}</span>
      </header>
      <DashboardTrend items={rows(page.trend)} fields={["pending","handled"]} periodField="day"
        seriesLabels={{pending:"日末待我处理",handled:"当日已处理"}} units="单"
        description="截至昨日的近 7 天（北京时间）。待处理为每日结束时分配给我的待办，已处理为我当天检查或提交审核决定的工单数，同一工单每天计一次。" />
    </section>}
  </>;
}
