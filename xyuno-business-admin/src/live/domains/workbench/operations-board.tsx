import { SectionCard } from "../../shared/section-card";
import { RequestNotification } from "@/live/shared/lists/request-notification";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { cardScroll } from "@/components/ui/table";
import { MetricLabel } from "../../shared/metrics/metric-help";
import { metricDescriptions } from "../../shared/metrics/metric-descriptions";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { object, rows, str, type Row } from "../../infra/api";
import "./operations-board.css";
import { metricColor, seriesColor } from "../../shared/charts/chart-style";
import { SnapshotRangePicker, emptySnapshotRange } from "../analytics/snapshot-time-picker";
import { SnapshotTrend } from "../analytics/snapshot-trend";
import { SnapshotReading } from "../analytics/snapshot-reading";
import { DurationDistribution } from "../analytics/duration-distribution";
import type { OverviewComparison } from "../analytics/overview-comparison";

const periods = [
  ["24h", "24 小时"],
  ["3d", "3 天"],
  ["7d", "7 天"],
  ["15d", "15 天"],
  ["30d", "30 天"],
  ["90d", "90 天"],
];
// 队列配置：来源键、显示名称、图标名称、颜色主题
const reviewQueues: [string, string, string, string][] = [
  ["publication", "作品发布审核", "file-check", "green"],
  ["creator", "创作者申请", "fountain-pen", "violet"],
  ["report", "举报处理", "flag", "red"],
  ["generation", "生成内容审核", "file-chart", "blue"],
  ["support", "客服工单审核", "call-headset", "amber"],
  ["credit_grant", "积分发放申请", "coins", "amber"],
  ["payment_review", "支付核对", "coins", "red"],
  ["notice_grant", "通知发奖", "coins", "amber"],
  ["creator_settlement", "创作者结算", "coins", "amber"],
];
const otherQueues: [string, string, string, string, string][] = [
  ["tickets", "客服待处理", "call-headset", "blue", "open"],
  ["participations", "活动申请", "clipboard-check", "amber", "pending"],
  ["withdrawals", "沙箱提现", "wallet", "green", "pending"],
  ["earnings", "收益结算", "coins", "green", "ready"],
];
const workflowQueues: [string, string, string][] = [
  ["available", "我可领取", "green"],
  ["unassigned", "待配置", "amber"],
  ["exception", "执行异常", "red"],
];
const todoGrid = "grid grid-cols-1 gap-2 @min-[30rem]:grid-cols-2 @min-[49rem]:grid-cols-3";
const iconBox = "size-8 rounded-lg flex items-center justify-center flex-none";
const iconStyles: Record<string, string> = {
  green: "bg-primary/12 text-primary",
  violet: "bg-violet-100 text-violet-700 dark:bg-violet-500/12 dark:text-violet-400",
  red: "bg-destructive/10 text-destructive",
  blue: "bg-info/10 text-info",
  amber: "bg-warning/10 text-warning",
};
const queueGroups: Record<string, string> = { tickets: "客服工单", participations: "推广活动", withdrawals: "财务管理", earnings: "财务管理" };
function TodoLink({ module, label, count, search, icon, tone }: {
  module: string; label: string; count: number; search: Record<string, string>; icon: string; tone: string;
}) {
  const group = module === "work-orders" ? (search.source ? "审核工单" : "工单队列") : queueGroups[module];
  const description = module === "work-orders" && search.source
    ? `${search.queue === "mine" ? "当前分配给我" : "当前团队队列中"}待处理的${label}工单数，包含以往尚未处理的工单。`
    : metricDescriptions[label];
  const hasData = count > 0;
  const iconClass = iconStyles[tone] || iconStyles.blue;
  return <Link to="/$module" params={{ module }} search={search} title={description}
    className={"flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors focus-visible:outline-primary " +
      (hasData ? "bg-card hover:bg-muted/50" : "bg-muted/30 text-muted-foreground hover:bg-muted/50")}>
    <span className={iconBox + " " + iconClass + (hasData ? "" : " opacity-50")}>
      <TodoIcon name={icon} />
    </span>
    <span className="min-w-0 flex-1"><span className={"block whitespace-nowrap text-sm " + (hasData ? "font-medium" : "")}>{label}</span>
      <span className="text-xs text-muted-foreground">{group}</span></span>
    <span className={"text-lg font-semibold tabular-nums leading-none " + (hasData ? "" : "text-muted-foreground")}>{count}</span>
    <svg aria-hidden="true" className="size-4 text-muted-foreground flex-none" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M6 4l4 4-4 4"/></svg>
  </Link>;
}
// 简单图标组件
function TodoIcon({ name }: { name: string }) {
  const icons: Record<string, React.ReactNode> = {
    "file-check": <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className="size-4"><rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.5"/><path d="M5.5 8l2 2 3.5-4"/></svg>,
    "fountain-pen": <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className="size-4"><path d="M4 12l-2 2 2-.5L12.5 5l-1.5-1.5L3 11.5"/><path d="M11 4l1-1 1 1-1 1"/></svg>,
    "flag": <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className="size-4"><path d="M3 2v12"/><path d="M3 4h9l-2 2 2 2H3"/></svg>,
    "file-chart": <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className="size-4"><rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.5"/><path d="M5.5 10V7M8 10V5.5M10.5 10V8"/></svg>,
    "call-headset": <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className="size-4"><path d="M3.75 10.75V6.5a4.25 4.25 0 018.5 0v4.25l1 1h-10.5z"/><line x1="6.5" y1="13.75" x2="9.5" y2="13.75"/></svg>,
    "coins": <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className="size-4"><ellipse cx="8" cy="5.5" rx="5" ry="2"/><path d="M3 5.5v5c0 1.1 2.2 2 5 2s5-.9 5-2v-5"/></svg>,
    "clipboard-check": <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className="size-4"><rect x="3" y="3" width="10" height="11" rx="1.5"/><path d="M5.5 8l1.5 1.5 3-3.5"/></svg>,
    "wallet": <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className="size-4"><rect x="2" y="4" width="12" height="9" rx="1.5"/><path d="M11 9h.01"/></svg>,
  };
  return icons[name] || icons["file-check"];
}

export function TodoOverview({ summary, pending, loading, error }: { summary?: Row; pending: Row; loading: boolean; error: string }) {
  const [scope, setScope] = useState<"mine" | "team">("mine");
  const mine = object(summary?.mine), team = object(summary?.team);
  const canMine = reviewQueues.some(([key]) => typeof mine[key] === "number") || typeof summary?.available === "number";
  const canTeam = reviewQueues.some(([key]) => typeof team[key] === "number") || otherQueues.some(([key]) => typeof pending[key] === "number")
    || typeof summary?.unassigned === "number" || typeof summary?.exception === "number";
  const selected = scope === "mine" && canMine || !canTeam ? "mine" : "team";
  const counts = selected === "mine" ? mine : team;
  const visibleWorkflowQueues = workflowQueues.filter(([key]) =>
    (selected === "mine" ? key === "available" : key !== "available") && typeof summary?.[key] === "number");
  if (!loading && !error && !canMine && !canTeam) return null;
  return <SectionCard title="当前待办" actions={
      <div className="board-periods" aria-label="待办范围">
        {canMine && <button type="button" aria-pressed={selected === "mine"} onClick={() => setScope("mine")}>我的待办</button>}
        {canTeam && <button type="button" aria-pressed={selected === "team"} onClick={() => setScope("team")}>团队待办</button>}
      </div>
    }>
    <div className="@container">
    {loading && <p role="status" className="text-sm text-muted-foreground empty:hidden"><DeferredLoading>正在读取待办数量…</DeferredLoading></p>}
    <RequestNotification message={error} retained={!!summary} />
    <div className={(visibleWorkflowQueues.length === 1 ? "grid grid-cols-1 gap-2" : todoGrid) + " mb-2 empty:hidden"}>
      {visibleWorkflowQueues.map(([queue, label, tone]) =>
        <TodoLink key={queue} module="work-orders" label={label} count={Number(summary?.[queue])} search={{ queue }} icon="clipboard-list" tone={tone} />)}
    </div>
    <div className={todoGrid}>
      {reviewQueues.map(([source, label, icon, tone]) => typeof counts[source] === "number" &&
        <TodoLink key={source} module="work-orders" label={label} count={counts[source]} search={{ queue: selected, source }} icon={icon} tone={tone} />)}
      {selected === "team" && otherQueues.map(([module, label, icon, tone, status]) => typeof pending[module] === "number" &&
        <TodoLink key={module} module={module} label={label} count={pending[module]} search={{ status }} icon={icon} tone={tone} />)}
    </div>
    </div>
  </SectionCard>;
}
const dateText = (value: unknown, time = false) =>
  new Date(str(value)).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    ...(time ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
  });
const more =
  "text-xs font-medium text-foreground underline-offset-4 hover:underline";

const indicators = [
  ["logged_in_count", "登录在线", "人"],
  ["guest_count", "游客在线", "人"],
  ["active_sessions", "活跃会话", "个"],
  ["voice_playing", "语音播放中", "个"],
];
const shanghaiDate = (time: number) =>
  new Date(time + 8 * 3600000).toISOString().slice(0, 10);
function inputDate(time: number) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 23);
}
const dayMs = 86400000;
export function PeriodSelector({
  range,
  onChange,
}: {
  range: string;
  onChange: (r: string) => void;
}) {
  return (
    <div className="board-periods" aria-label="统计周期">
      {periods.map(([id, title]) => (
        <button
          key={id}
          aria-pressed={id === range}
          onClick={() => onChange(id)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}
function dayPeaks(samples: Row[], field: string) {
  const peaks = new Map<string, number>();
  for (const sample of samples) {
    const day = shanghaiDate(Date.parse(str(sample.captured_at)));
    peaks.set(day, Math.max(peaks.get(day) ?? 0, Number(sample[field])));
  }
  return peaks;
}
function DailyDistribution({ start, end, peaks, title, filters }: {
  start: number;
  end: number;
  peaks: Map<string, number>;
  title: string;
  filters: Record<string, string>;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState("");
  const firstDay = Date.parse(shanghaiDate(start) + "T00:00:00+08:00");
  const offset = new Date(firstDay + 8 * 3600000).getUTCDay();
  const days = Math.floor((end - firstDay) / dayMs) + 1;
  const maxPeak = Math.max(1, ...peaks.values());
  const months: { column: number; label: string }[] = [];
  const cells = Array.from({ length: days }, (_, i) => {
    const time = firstDay + i * dayMs;
    const day = shanghaiDate(time);
    const week = Math.floor((offset + i) / 7) + 1;
    if (!i || day.endsWith("-01")) {
      if (months.length && week - months[months.length - 1].column < 2) months.pop();
      months.push({ column: week, label: Number(day.slice(5, 7)) + "月" });
    }
    const peak = peaks.get(day);
    const level = peak == null ? -1 : peak === 0 ? 0 : Math.ceil(peak / maxPeak * 4);
    const label = day + " · " + (peak == null ? "无快照" : title + "峰值 " + peak);
    const lower = Math.max(time, start);
    const upper = Math.min(time + dayMs - 1, end);
    if (lower === upper) {
      // A window ending at midnight can contain just that instant in its final day.
      return <span key={day} data-level={level} tabIndex={0} aria-label={label} title={label}
        onFocus={() => setDetail(label)} onBlur={() => setDetail("")}
        onMouseEnter={() => setDetail(label)} onMouseLeave={() => setDetail("")} />;
    }
    return <Link key={day} data-level={level} title={label} aria-label={label}
      onFocus={() => setDetail(label)} onBlur={() => setDetail("")}
      onMouseEnter={() => setDetail(label)} onMouseLeave={() => setDetail("")}
      to="/$module" params={{ module: "dashboard" }}
      search={{ ...filters, view: "overview", range: "custom",
        from: inputDate(lower), to: inputDate(upper) }}
    />;
  });
  useEffect(() => {
    if (scroll.current) scroll.current.scrollLeft = scroll.current.scrollWidth;
    setDetail("");
  }, [start, end, title]);
  return <>
    <p>按周与星期查看每日快照峰值</p>
    <div className="board-calendar-layout">
      <div className="board-weekdays" aria-hidden>{["日","一","二","三","四","五","六"].map(d => <span key={d}>{d}</span>)}</div>
      <div className="board-calendar-scroll" ref={scroll}>
        <div className="board-months" aria-hidden>{months.map(m => <span key={m.column} style={{ gridColumn: m.column }}>{m.label}</span>)}</div>
        <div className="board-calendar">
          {Array.from({ length: offset }, (_, i) => <span key={i} />)}
          {cells}
        </div>
      </div>
    </div>
    <footer><small>{shanghaiDate(start)} — {shanghaiDate(end)}</small>
      <small className="board-heat-key">低 {[0,1,2,3,4].map(level => <i key={level} data-level={level} />)} 高 <i data-level={-1} /> 无快照</small>
    </footer>
    <p className="board-calendar-detail">{detail || (peaks.size ? "悬停或聚焦查看峰值，选择日期查看当日快照。" : "所选时段暂无快照，在线峰值未知。")}</p>
  </>;
}
export function BoardCharts({
  data,
  range,
  filters = {},
  comparison,
}: {
  data: Row;
  range: string;
  filters?: Record<string, string>;
  comparison: OverviewComparison;
}) {
  const [linked, setLinked] = useState(true);
  const [sharedRange, setSharedRange] = useState(emptySnapshotRange);
  const [sharedTime, setSharedTime] = useState("");
  const [hovering, setHovering] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selectedMetric, setSelectedMetric] = useState("logged_in_count");
  const [ascending, setAscending] = useState(false);
  const [compare, setCompare] = useState(true);
  const { start, end, loading: comparing, error: issue } = comparison;
  const byCapturedTime = (a: Row, b: Row) => Date.parse(str(a.captured_at)) - Date.parse(str(b.captured_at));
  const samples = [...rows(data.online_series)].sort(byCapturedTime);
  const prior = [...rows(comparison.data?.online_series)].sort(byCapturedTime);
  const last = samples.at(-1), lastPrior = prior.at(-1);
  const span = end - start;
  const priorOffset = span + 1;
  const peaks = dayPeaks(samples, "logged_in_count");
  const hourly = span <= dayMs;
  const bucketMs = hourly ? 3600000 : dayMs;
  const bucket = (time: number) => Math.floor((time + 8 * 3600000) / bucketMs);
  const values = (list: Row[], offset: number, metric: string) => {
    const map = new Map<number, number>();
    for (const r of list) {
      const k = bucket(Date.parse(str(r.captured_at)) + offset);
      map.set(k, Math.max(map.get(k) ?? 0, Number(r[metric])));
    }
    return map;
  };
  function trend(metric: string) {
    const current = values(samples, 0, metric),
      previous = values(prior, priorOffset, metric);
    return Array.from(
      { length: Math.max(0, bucket(end) - bucket(start) + 1) },
      (_, i) => {
        const k = bucket(start) + i;
        return {
          time: new Date(k * bucketMs - 8 * 3600000).toISOString(),
          current: current.get(k),
          previous: previous.get(k),
        };
      },
    );
  }
  const sharedTimes = trend("logged_in_count").map(point => point.time);
  const selectedTime = sharedTimes.includes(sharedTime) ? sharedTime : "";
  useEffect(() => { setSharedTime(""); setSharedRange(emptySnapshotRange); setHovering(false); }, [start, end, bucketMs]);
  const top = rows(data.feature_top).sort(
      (a, b) => (Number(a.calls) - Number(b.calls)) * (ascending ? 1 : -1),
    ),
    totalCalls = top.reduce((s, r) => s + Number(r.calls), 0);
  return (
    <div className="xb-board">
      <section className="board-section" aria-labelledby="snapshot-metrics">
        <header className="board-section-heading">
          <h2 id="snapshot-metrics">在线快照</h2>
        </header>
        <p className="text-xs text-muted-foreground">
          {last ? "本期最近快照 · " + dateText(last.captured_at, true) : "本期暂无快照"}
          {compare && <>；{comparing ? <DeferredLoading>正在读取前期…</DeferredLoading> : issue ? "前期读取失败"
            : lastPrior ? "前期最近快照 · " + dateText(lastPrior.captured_at, true) : "前期暂无快照"}</>}
        </p>
        <div className="board-strip">
          {indicators.map(([key, label, unit], index) => <SnapshotReading key={key}
            metric={key} {...{label, unit, index, samples, last, lastPrior, compare, comparing, start, end, bucketMs}}
            issue={issue} selected={selectedMetric === key}
            onSelect={() => { setSelectedMetric(key); setExpanded(false); }} />)}
        </div>
        <div className="board-toolbar board-comparison">
          <div className="flex flex-wrap gap-4">
            <label>
              <Checkbox

                checked={compare}
                onCheckedChange={(e) => setCompare((e === true))}
              />{" "}
              对比前一周期
            </label>
            {expanded && <label>
              <Checkbox

                checked={linked}
                onCheckedChange={(e) => { setLinked(e === true); setHovering(false); }}
              />{" "}
              联动悬停
            </label>}
          </div>
          {expanded && linked && <div className="snapshot-trend-picker"><span>统一范围</span>
            <SnapshotRangePicker times={sharedTimes} value={sharedRange} hourly={hourly} label="四图"
              onChange={next => { setSharedRange(next); setSharedTime(""); setHovering(false); }} />
          </div>}
          <Button type="button" variant="outline" size="sm" aria-expanded={expanded}
            aria-controls="snapshot-trends" onClick={() => setExpanded(value => !value)}>
            {expanded ? "收起四图" : "展开四图"}
          </Button>
        </div>

        <div id="snapshot-trends" className="board-trends">
          {indicators.filter(([metric]) => expanded || metric === selectedMetric).map(([metric, label, unit]) => (
            <SnapshotTrend key={`${metric}:${start}:${end}:${linked && expanded}`}
              {...(expanded && linked ? {viewRange:sharedRange, onRangeChange:setSharedRange, selectedTime, onSelectTime:setSharedTime, hovering, onHoverChange:setHovering} : {})} metric={metric} points={trend(metric)} {...{ label, unit, hourly,
              linked: expanded && linked, compare, comparing, issue, start, end, bucketMs }} />
          ))}
        </div>
      </section>
      <section className="board-section" aria-labelledby="business-charts">
        <header className="board-section-heading"><h2 id="business-charts">运营图表</h2></header>
        <div className="board-fixed">
          <section className="board-panel">
            <header>
              <h2><MetricLabel label="功能调用排行" /></h2>
              <div className="board-rank-tools">
                <SelectControl
                  aria-label="功能排行排序"
                  className="w-auto shrink-0 px-2 text-xs data-[size=default]:h-8"
                  value={ascending ? "asc" : "desc"}
                  onValueChange={(e) => setAscending(e === "asc")}
                >
                  <option value="desc">降序</option>
                  <option value="asc">升序</option>
                </SelectControl>
                <Link
                  className={more}
                  to="/$module"
                  params={{ module: "dashboard" }}
                  search={{ ...filters, view: "features", range }}
                >
                  功能明细
                </Link>
              </div>
            </header>
            <ol className={cardScroll + " board-rank"}>
              {top.map((r, i) => (
                <li key={str(r.feature)}>
                  <Link to="/$module" params={{ module: "dashboard" }}
                    search={{ ...filters, view: "features", range, feature: str(r.feature) }}>
                  <div>
                    <span>
                      {String(i + 1).padStart(2, "0")}
                      {str(r.label || r.feature)}
                    </span>
                    <strong>{Number(r.calls).toLocaleString()} 次</strong>
                  </div>
                  <small>
                    占榜内调用{" "}
                    {totalCalls
                      ? ((Number(r.calls) / totalCalls) * 100).toFixed(1)
                      : 0}
                    %
                  </small>
                  <div className="board-track">
                    <i
                      style={{
                        background: metricColor(str(r.feature)),
                        width:
                          (Number(r.calls) / Math.max(1, totalCalls)) * 100 + "%",
                      }}
                    />
                  </div>
                  </Link>
                </li>
              ))}
            </ol>
            {!top.length && <p className="board-no-data">所选时段暂无调用</p>}
          </section>
          <section className="board-panel">
            <header>
              <h2><MetricLabel label="每日登录在线峰值" /></h2>
              <small>{peaks.size} 天有记录</small>
            </header>
            <DailyDistribution {...{start, end, peaks}} title="登录在线" filters={filters} />
          </section>
          <section className="board-panel">
            <header>
              <h2><MetricLabel label="用户在线时长分布" /></h2>
              <Link
                className={more}
                to="/$module"
                params={{ module: "dashboard" }}
                search={{ ...filters, view: "users", range }}
              >
                用户分析
              </Link>
            </header>
            <DurationDistribution groups={rows(data.duration_buckets)} />
          </section>
          <section className="board-panel">
            <header><h2><MetricLabel label="转化漏斗" /></h2></header>
            <FunnelChart items={rows(data.funnel)} />
          </section>
        </div>
      </section>
    </div>
  );
}

function FunnelChart({ items }: { items: Row[] }) {
  if (!items.length) return <p className="board-no-data">所选时段暂无转化记录</p>;
  const peak = Math.max(1, ...items.map(row => Number(row.value)));
  return <ol className={cardScroll + " grid gap-3 pt-3"}>
    {items.map((row, index) => <li key={str(row.label)}>
      <div className="flex justify-between gap-3 text-sm"><span><MetricLabel label={str(row.label)} /></span><strong>{str(row.value)}</strong></div>
      <div className="board-track"><i style={{background: seriesColor(index), width: Number(row.value) / peak * 100 + "%"}} /></div>
    </li>)}
  </ol>;
}
