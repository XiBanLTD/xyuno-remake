import { useBackSearch } from "../../shared/back-link";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, Tooltip, XAxis, YAxis } from "recharts";
import { RightDrawer } from "@/components/shared/right-drawer";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { apiPath, rows, str } from "../../infra/api";
import { chartAxis, chartGrid, chartTooltipStyle, seriesColor } from "../../shared/charts/chart-style";
import { conclusionNames, ReadFeedback, sourceNames, useResource } from "../workflows/shared";
import type { Member } from "./directory";
import { roleName } from "./directory";
import { dayLabel, formatDuration, formatHours, formatWait, monthDay, parsePerson, rangeQuery, stale, waitHours, workloadPath, type Person } from "./model";
const stamp = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const eventNames: Record<string, string> = {
  claim: "领取工单", assign: "转派工单", check: "确认检查项", check_issue: "标记检查问题", check_resolved: "解决检查问题", decide: "提交审核决定",
};
const outcomes = [["approved", "通过", "var(--chart-1)"], ["rejected", "驳回", "var(--destructive)"], ["upheld", "举报成立", "var(--chart-4)"], ["dismissed", "举报不成立", "var(--chart-2)"]] as const;
const orderTitle = (title: unknown, id: string) => str(title).trim() || "工单 #" + id.slice(0, 8);
const section = "grid gap-2";
const list = "divide-y rounded-lg border";
function Stat({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-lg bg-muted px-3 py-2"><dd className="text-base font-semibold tabular-nums">{value}</dd><dt className="text-xs text-muted-foreground">{label}</dt></div>;
}
function DailyChart({ person, bySource }: { person: Person; bySource: { day: string; source: string; handled: number }[] }) {
  const sources = [...new Set(bySource.map(r => r.source))];
  const data = person.daily.map(d => ({ label: dayLabel(d.day) + "日", hold: d.holding_end,
    ...Object.fromEntries(sources.map(s => [s, bySource.find(r => r.day === d.day && r.source === s)?.handled ?? 0])) }));
  return <ComposedChart width={440} height={190} data={data} role="img" aria-label="每日处理量与日末持有" margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
    <CartesianGrid {...chartGrid} /><XAxis dataKey="label" {...chartAxis} /><YAxis allowDecimals={false} {...chartAxis} />
    <Tooltip contentStyle={chartTooltipStyle} /><Legend wrapperStyle={{ fontSize: 11 }} />
    {sources.map((s, i) => <Bar key={s} dataKey={s} name={sourceNames[s] ?? s} stackId="handled" fill={seriesColor(i)} isAnimationActive={false} />)}
    <Line dataKey="hold" name="日末持有" stroke="var(--foreground)" strokeDasharray="4 3" dot={false} isAnimationActive={false} />
  </ComposedChart>;
}
export function PersonDrawer({ id, from, to, source, member, summary, close }: {
  id: string; from: string; to: string; source: string; member?: Member; summary?: Person; close: () => void;
}) {
  const back = useBackSearch("人员工作量");
  const detail = useResource(apiPath(`${workloadPath}/${encodeURIComponent(id)}`, rangeQuery(from, to, source)), true);
  const page = detail.page;
  const person = useMemo(() => page?.person ? parsePerson(page.person as never) : summary, [page, summary]);
  const name = member?.label ?? id;
  const meta = [member?.username, member && roleName(member.role), member?.tenant, monthDay(from) + " – " + monthDay(to)].filter(Boolean).join(" · ");
  const total = person ? Object.values(person.conclusions).reduce((a, b) => a + b, 0) : 0;
  return <RightDrawer onClose={close} title={name + (member?.disabled ? "（已停用）" : "")} description={meta}>
    <div className="grid gap-5 text-sm" aria-busy={detail.loading}>
      {detail.error && <ReadFeedback error={detail.error} refresh={detail.refresh} />}
      {person && <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="处理量" value={person.handled} /><Stat label="已决定" value={person.decided} />
        <Stat label="用时中位" value={formatDuration(person.duration_median_seconds)} /><Stat label="用时 P90" value={formatDuration(person.duration_p90_seconds)} />
      </dl>}
      {!page && !detail.error && <Skeleton className="h-48" />}
      {page && person && <>
        <section aria-label="每日处理量" className={section}><h3 className="font-medium">每日处理量（按来源）与日末持有</h3>
          <div className="overflow-x-auto"><DailyChart person={person} bySource={rows(page.by_source).map(r => ({ day: str(r.day), source: str(r.source), handled: Number(r.handled) || 0 }))} /></div></section>
        <section aria-label="决定结论" className={section}><h3 className="font-medium">决定结论</h3>
          <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={outcomes.map(([k, n]) => `${n} ${person.conclusions[k]}`).join("，")}>
            {outcomes.map(([k, , color]) => <span key={k} style={{ width: total ? person.conclusions[k] / total * 100 + "%" : 0, background: color }} />)}</div>
          <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">{outcomes.map(([k, n, color]) => <span key={k}><i className="me-1 inline-block size-2 rounded-sm" style={{ background: color }} />{n} {person.conclusions[k]}</span>)}</p>
          <p className="text-xs text-muted-foreground">检查项问题 {person.check_issues} · 转入 {person.transferred_in} · 转出 {person.transferred_out} · 活跃时长（估算）{formatHours(person.active_seconds) || "0h"}</p></section>
        <section aria-label="当前持有" className={section}>
          <h3 className="font-medium">当前持有 {person.holding} 张 <span className="font-normal text-muted-foreground">· 按等待时长排序</span></h3>
          {rows(page.holding).length ? <ul className={list}>{rows(page.holding).map(o => {
            const waited = waitHours(o.assigned_at ? str(o.assigned_at) : null);
            return <li key={str(o.id)}><Link to="/$module" params={{ module: "work-orders" }} search={{ record: str(o.id), ...back }}
              className="flex min-w-0 items-center gap-2 px-3 py-2 hover:bg-muted/50 focus-visible:outline-primary">
              <span className="shrink-0 rounded bg-muted px-1.5 text-xs text-muted-foreground">{sourceNames[str(o.source)] ?? str(o.source)}</span>
              <span className="min-w-0 flex-1 truncate">{orderTitle(o.display_title, str(o.id))}</span>
              <span className={cn("shrink-0 text-xs tabular-nums", stale(waited) && "font-semibold text-warning")}>{o.assigned_at ? "等待 " + formatWait(waited) : "—"}</span></Link></li>;
          })}</ul> : <p className="text-muted-foreground">当前没有持有的工单。</p>}
          {person.holding > rows(page.holding).length && <p className="text-xs text-muted-foreground">仅显示等待最久的 {rows(page.holding).length} 张。</p>}</section>
        <section aria-label="最近操作" className={section}><h3 className="font-medium">最近操作</h3>
          {rows(page.recent).length ? <ul className={list}>{rows(page.recent).map((r, i) => {
            const event = str(r.event), label = (event === "decide" && conclusionNames[str(r.conclusion)]) || eventNames[event] || event;
            return <li key={str(r.order_id) + i}><Link to="/$module" params={{ module: "work-orders" }} search={{ record: str(r.order_id), ...back }}
              className="grid gap-0.5 px-3 py-2 hover:bg-muted/50 focus-visible:outline-primary">
              <span className="flex items-baseline justify-between gap-3"><span className="font-medium">{label}</span>
                <time dateTime={str(r.at)} className="text-xs tabular-nums text-muted-foreground">{stamp.format(new Date(str(r.at)))}</time></span>
              <span className="truncate text-xs text-muted-foreground">{orderTitle(r.title, str(r.order_id))}</span></Link></li>;
          })}</ul> : <p className="text-muted-foreground">该范围内没有操作记录。</p>}</section>
      </>}
    </div>
  </RightDrawer>;
}
