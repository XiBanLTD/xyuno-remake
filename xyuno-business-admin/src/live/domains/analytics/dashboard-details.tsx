import { ListState } from "../../shared/lists/list-layout";
import { DeferredLoading, SelectControl, type TableSort } from "@xinyuzhou/admin-ui";
import { ReportTable } from "../../shared/lists/report-table";
import { sortReport,useReportSort } from "../../shared/lists/report-sort";
import { MetricHelp } from "../../shared/metrics/metric-help";
import { MetricCard as SharedMetricCard } from "../../shared/metrics/metric-card";
import { metricDescriptions } from "../../shared/metrics/metric-descriptions";
import "./overview-metric-comparison.css";
import { useState, type ReactNode } from "react";
import { dailyOnlineSamples, dailyOnlineStats, MetricSparkline } from "../../shared/metrics/metric-sparkline";
import { KpiDailyBars } from "../../shared/charts/kpi-daily-bars";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/shared/ui";
import type { OverviewComparison } from "./overview-comparison";
import { object, rows, str, type Row, type Value } from "../../infra/api";
import { display } from "../../shared/display";

export const percent = (value: Value | undefined) =>
  value == null ? "—" : (Number(value) * 100).toFixed(1) + "%";
const multiplier = (value: Value | undefined) =>
  value == null ? "—" : Number(value) / 10000 + " 倍";
const count = (value: Value | undefined) =>
  value == null ? "—" : Number(value).toLocaleString("zh-CN", {maximumFractionDigits: 1});

type Column = [field: string, title: string, format?: (value: Value | undefined) => string, align?: "end"];

function Records({ items, columns, empty, descriptions, sortable = false }: { items: Row[]; columns: Column[]; empty: string; descriptions?: Record<string, string>; sortable?: boolean }) {
  const sort = useReportSort();
  if (!items.length) return <ListState compact title={empty} />;
  return <ReportTable<Row> id={"dashboard-detail-" + columns.map(([key])=>key).join("-")} label={columns.map(c=>c[1]).join(" / ")}
    sort={sortable ? sort : undefined} rows={sortReport(items,sort.value,["count"])} rowKey={(_,i)=>i}
    columns={columns.map(([id,header,format,align])=>({id,header,align,sortable,
      headerAccessory: !sortable && <MetricHelp label={header} description={descriptions?.[id]}/>,
      cell:row=>format ? format(row[id]) : display(row[id],id),
    }))}/>;
}

const canDrill = (row: Row) => row.count != null && Number(row.count) > 0 && !!str(row.error_code).trim();

const failureSortOptions: { value: string; label: string; sort: TableSort }[] = [
  { value: "default", label: "默认顺序", sort: null },
  { value: "count-desc", label: "次数从高到低", sort: { columnId: "count", direction: "desc" } },
  { value: "count-asc", label: "次数从低到高", sort: { columnId: "count", direction: "asc" } },
  { value: "label-asc", label: "原因名称升序", sort: { columnId: "label", direction: "asc" } },
  { value: "label-desc", label: "原因名称降序", sort: { columnId: "label", direction: "desc" } },
];

export function FailureReasons({ items, title, onDetail }: { items: Row[]; title?: string; onDetail?: (row: Row) => void }) {
  const [sortValue, setSortValue] = useState("default");
  const sort = failureSortOptions.find(option => option.value === sortValue)?.sort ?? null;
  const reasons = sortReport(items.filter(row => str(row.label) || str(row.error_code).trim()), sort, ["count"]);
  return <div className="@container min-w-0 space-y-3">
    {(title || reasons.length > 1) && <div className="flex flex-wrap items-center justify-end gap-2">
      {title && <h3 className="me-auto text-base font-semibold">{title}</h3>}
      {reasons.length > 1 && <SelectControl aria-label="异常原因排序" value={sortValue} onValueChange={setSortValue} className="h-8 min-w-0">
        {failureSortOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </SelectControl>}
    </div>}
    {reasons.length ? <dl aria-label="异常原因" className="grid gap-2 @2xl:grid-cols-3">
      {reasons.map((row, index) => {
        const label = str(row.label) || "业务异常";
        const errorCode = str(row.error_code).trim();
        const occurrences = row.count == null ? "未采集" : `${count(row.count)} 次`;
        return <div key={errorCode || `${label}-${index}`} className="flex min-w-0 flex-wrap content-start items-baseline gap-x-3 gap-y-0.5 rounded-md border bg-muted/30 px-3 py-2.5">
          <dt className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{label}</dt>
          <dd className="shrink-0 text-sm font-semibold tabular-nums">
            {onDetail && canDrill(row)
              ? <Button variant="link" className="h-auto p-0 underline" aria-label={`${label} ${occurrences}，查看明细`} onClick={() => onDetail(row)}>{occurrences}</Button>
              : occurrences}
          </dd>
          {errorCode && errorCode !== label && <dd className="basis-full text-xs text-muted-foreground [overflow-wrap:anywhere]"><code>{errorCode}</code></dd>}
        </div>;
      })}
    </dl> : <ListState compact title="所选时段内没有业务异常记录" />}
  </div>;
}

export function WeightHistory({ items, showWork = true }: {items: Row[]; showWork?: boolean}) {
  const columns: Column[] = [
    ["created_at", "时间"],
    ["action", "操作", value => value === "boost" ? "加精" : value === "revoke" ? "撤销加精" : display(value)],
    ["old_multiplier_bps", "原权重", multiplier, "end"], ["new_multiplier_bps", "新权重", multiplier, "end"],
    ["reason", "调整原因"], ["actor_id", "操作人"],
  ];
  if (showWork) columns.splice(1, 0, ["publication_id", "作品 ID"]);
  return <Records items={items} columns={columns} empty="暂无权重变更" />;
}

type MetricCard = [label: string, value: string, comparison?: ReactNode, detail?: string, trend?: ReactNode, description?: string, metricKey?: string];
export function MetricCards({ items, columns = "sm:grid-cols-4" }: { items: MetricCard[]; columns?: string }) {
  const charted = items.some(item => item[4]);
  return <dl className={`grid gap-3 ${charted ? "grid-cols-1" : "grid-cols-2"} ${columns}`}>
    {items.map(([title, value, comparison, detail, trend]) => <SharedMetricCard key={title} label={title} value={value} className={`min-w-0 rounded-lg border bg-card px-4 py-3 ${trend ? "metric-with-trend" : ""}`}>
      {comparison && <dd className="mt-1 text-xs leading-relaxed text-muted-foreground tabular-nums" title={detail}>{comparison}</dd>}
      {trend && <dd className="metric-trend-slot">{trend}</dd>}
    </SharedMetricCard>)}
  </dl>;
}

function OverviewMetricCards({items, samples}: {items: MetricCard[]; samples: Row[]}) {
  const latest = samples.at(-1);
  // Resolve tied peaks to the latest actual sample, matching the emphasized daily point.
  const peak = samples.reduce<Row | undefined>((best, sample) => sample.logged_in_count != null
    && (!best || Number(sample.logged_in_count) >= Number(best.logged_in_count)) ? sample : best, undefined);
  const units = ["人", "人", "分钟", "人", "人", "", "个", "次"];
  return <dl className="overview-metrics">
    {items.map(([title, value, comparison, detail, trend, description, metricKey], index) => {
      const wide = index < 2;
      const sample = index === 0 ? latest : peak;
      return <SharedMetricCard key={title} metricKey={metricKey} label={title} description={description}
        className={`overview-metric${wide ? " overview-metric-wide" : " overview-metric-compact"}`}
        titleClassName="overview-metric-title text-xs text-muted-foreground"
        titlePrefix={wide && <span className={index === 0 ? "overview-metric-icon-current" : "overview-metric-icon-peak"}><Icon name={index === 0 ? "activity" : "trending-up"} /></span>}
        valueClassName="overview-metric-reading" value={<>
          <span className="overview-metric-number">{value}{value !== "—" && units[index] && <small>{units[index]}</small>}</span>
          {comparison && <span className="overview-metric-comparison" title={detail}>{comparison}</span>}
        </>}>
        {wide && <dd className="overview-metric-time">{sample?.captured_at && value !== "—"
          ? <>{index === 0 ? "采样于 " : "峰值出现于 "}<time dateTime={str(sample.captured_at)}>{new Date(str(sample.captured_at)).toLocaleString("zh-CN", {
            timeZone:"Asia/Shanghai", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23",
          })}</time></> : "暂无采样时间"}</dd>}
        {trend && <dd className={wide ? "metric-trend-slot" : "overview-compact-chart-slot"}>{trend}</dd>}
      </SharedMetricCard>;
    })}
  </dl>;
}

export function WorkMetrics({ work }: {work: Row}) {
  const kind = work.kind === "character" ? "角色" : work.kind === "story" ? "故事" : str(work.kind);
  return <div className="grid gap-4">
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
      {[
        ["作品 ID", str(work.id)], ["作品类型", kind], ["发布时间", display(work.published_at, "published_at")],
        ["权重到期", work.weight_expires_at ? display(work.weight_expires_at, "weight_expires_at") : "未设置"],
      ].map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>)}
    </dl>
    <MetricCards items={[
      ["阅读次数", count(work.read_count)], ["对话轮次", count(work.conversation_turns)],
      ["点赞", count(work.likes)], ["收藏", count(work.collections)],
      ["热度", count(work.heat)], ["推流权重", work.multiplier == null ? "—" : work.multiplier + " 倍"],
    ]} />
    <section><h3 className="mb-2 font-medium">互动来源</h3><Records sortable items={rows(work.interaction_sources)}
      columns={[["source", "来源"], ["count", "互动次数", count, "end"]]} empty="暂无来源记录" /></section>
    <section><h3 className="mb-2 font-medium">近 7 天互动</h3><Records items={rows(work.trend_7d)}
      columns={[["day", "日期"], ["conversation_turns", "对话轮次", count, "end"], ["likes", "点赞", count, "end"], ["collections", "收藏", count, "end"]]}
      descriptions={{
        conversation_turns: "这一天与该作品关联的对话调用事件数。",
        likes: "这一天为该作品记录的点赞操作次数。",
        collections: "这一天为该作品记录的收藏操作次数。",
      }} empty="近 7 天没有互动记录" /></section>
    <section><h3 className="mb-2 font-medium">最近权重变更</h3><WeightHistory items={rows(work.weight_audits)} showWork={false} /></section>
  </div>;
}

const snapshotTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function changeText(value: number, baseline: number, isRate: boolean, unit = "") {
  if (value === baseline) return "持平";
  const delta = value - baseline;
  const prefix = delta > 0 ? "+" : "−";
  if (!isRate && baseline === 0) return prefix + count(Math.abs(delta)) + unit + "（基期为 0）";
  const magnitude = Math.abs(isRate ? delta * 100 : delta / baseline * 100);
  const rounded = magnitude < 0.1 ? "<0.1" : count(magnitude);
  return prefix + rounded + (isRate ? " 个百分点" : "%");
}

const snapshotFields = [
  ["logged_in_count", "登录在线", "人"], ["guest_count", "游客在线", "人"], ["active_sessions", "活跃会话", "个"],
  ["voice_playing", "语音播放中", "个"], ["running_tasks", "待处理及运行中任务", "个"],
];

function snapshotCard(samples: Row[], key: string, title: string, unit: string): MetricCard {
  const latest = samples.at(-1);
  const prior = samples.at(-2);
  if (latest && key === "running_tasks" && latest[key] == null) return [title, "—", "旧采样未按租户统计任务"];
  if (latest?.[key] == null) return [title, "—", "暂无快照"];
  const current = Number(latest[key]);
  const asOf = snapshotTime.format(new Date(str(latest.captured_at)));
  if (prior?.[key] == null) return [title, count(current), "暂无上一快照", "最近快照 " + asOf];
  return [title, count(current), "较上次快照 " + changeText(current, Number(prior[key]), false, unit),
    "最近快照 " + asOf + "，上次快照 " + snapshotTime.format(new Date(str(prior.captured_at))) + " · " + count(prior[key]) + unit];
}

const periodFields = [
  ["online_peak", "区间在线峰值", "人"], ["average_online_minutes", "平均在线分钟", " 分钟"],
  ["dau", "DAU", "人"], ["new_users", "新增用户", "人"], ["d1_retention", "次日留存", ""],
  ["active_works", "活跃作品", " 个"], ["feature_calls", "功能使用次数", " 次"],
];
function metricValue(response: Row, key: string) {
  const value = object(response.kpis)[key];
  if (value == null) return null;
  if (key === "online_peak" && !rows(response.online_series).length) return null;
  if (key === "average_online_minutes" && !rows(response.duration_buckets).some(bucket => Number(bucket.value) > 0)) return null;
  const samples = object(response.kpi_samples);
  if (key === "d1_retention" && (samples[key] === 0 || (samples[key] == null && Number(value) === 0))) return null;
  return Number(value);
}

export function DashboardIndicators({view, data, comparison}: {view: string; data: Row; comparison: OverviewComparison}) {
  if (view === "realtime") {
    const samples = data.sample_status
      ? [object(data.previous_online), object(data.online)].filter(sample => sample.captured_at)
      : rows(data.series);
    return <MetricCards columns="@3xl:grid-cols-4" items={snapshotFields.map(([key, label, unit]) => snapshotCard(samples, key, label, unit))} />;
  }
  const samples = [...rows(data.online_series)].sort((a, b) => Date.parse(str(a.captured_at)) - Date.parse(str(b.captured_at)));
  const onlineCard = snapshotCard(samples, "logged_in_count", "最近采样在线", "人");
  const dailyLatest = dailyOnlineSamples(samples, "latest"), dailyPeaks = dailyOnlineSamples(samples, "peak");
  const dailyStats = dailyOnlineStats(samples);
  if (dailyLatest.length) onlineCard[4] = <MetricSparkline label="最近采样在线" points={dailyLatest} dailyStats={dailyStats} caption="每日末次采样" emphasis="latest" />;
  const cards: MetricCard[] = [onlineCard];
  const period = object(data.period);
  const dailyStart = period.from ? Date.parse(str(period.from)) : comparison.start;
  const dailyEnd = period.to ? Date.parse(str(period.to)) : comparison.end;
  // Under 24h the server counts users for today (Shanghai day); a rolling previous window is not comparable.
  const today = object(data.user_period).today === true;
  for (const [key, periodLabel, unit] of periodFields) {
    const todayMetric = today && (key === "dau" || key === "new_users");
    const label = todayMetric ? "今日" + (key === "dau" ? "活跃用户" : "新增用户") : periodLabel;
    const value = metricValue(data, key);
    const isRate = key === "d1_retention";
    const format = isRate ? percent : count;
    const previous = todayMetric || comparison.loading || comparison.error ? null : comparison.data && metricValue(comparison.data, key);
    let note: ReactNode, detail: string | undefined;
    if (todayMetric) note = value == null ? "今日暂无数据" : "北京时间今日 0 点起";
    else if (value == null) note = "本期无可比样本";
    else if (comparison.loading) note = <DeferredLoading>正在读取前一期…</DeferredLoading>;
    else if (comparison.error) {
      note = "环比暂不可用";
    } else {
      if (previous == null) note = "前一期无可比样本";
      else {
        note = "较前一期 " + changeText(value, previous, isRate, unit);
        detail = "前一期 " + snapshotTime.format(comparison.start - (comparison.end - comparison.start) - 1)
          + " 至 " + snapshotTime.format(comparison.start - 1) + " · " + format(previous) + unit;
      }
    }
    // Only backend daily samples feed the mini charts; aggregate values remain independent.
    const trend = key === "online_peak"
      ? dailyPeaks.length ? <MetricSparkline label={label} points={dailyPeaks} dailyStats={dailyStats} caption="每日在线峰值" emphasis="peak" /> : undefined
      : <KpiDailyBars label={label} field={key} samples={rows(data.kpi_daily)} start={dailyStart} end={dailyEnd} format={format} unit={unit} />;
    const description = key === "online_peak" ? undefined : (metricDescriptions[periodLabel] ?? "")
      + (key === "average_online_minutes" ? " 柱图为当天有活动用户的平均在线分钟数，主值沿用累计在线时长的统计口径。" : "")
      + " 右侧迷你柱图与曲线展示所选区间末最多 7 个北京时间自然日的实际统计，边界日期仅统计所选时段。柱高与曲线按本图最大日值缩放；曲线保留真实零点，缺日断线，独立样本显示圆点。悬停或键盘聚焦可查看日期与数值。"
      + (todayMetric ? " 主值仅展示北京时间今日 0 点起的数据，不与前一滚动时段比较。" : isRate ? " 环比以百分点表示。" : "");
    cards.push([label, format(value), note, detail, trend, description, key]);
  }
  return <OverviewMetricCards items={cards} samples={samples} />;
}
