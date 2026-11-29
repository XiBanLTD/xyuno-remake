import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { ReportTable } from "./report-table";
import { sortReport,useReportSort } from "./report-sort";
import { MetricHelp, MetricLabel } from "./metric-help";
import { metricDescriptions } from "./metric-descriptions";
import "./overview-metric-comparison.css";
import { type ReactNode } from "react";
import { dailyOnlineSamples, MetricSparkline } from "./metric-sparkline";
import { TableText } from "@/components/ui/table";
import { Icon } from "@/components/shared/ui";
import type { OverviewComparison } from "./overview-comparison";
import { object, rows, str, type Row, type Value } from "./api";
import { display } from "./components";

export const percent = (value: Value | undefined) =>
  value == null ? "—" : (Number(value) * 100).toFixed(1) + "%";
const multiplier = (value: Value | undefined) =>
  value == null ? "—" : Number(value) / 10000 + " 倍";
const count = (value: Value | undefined) =>
  value == null ? "—" : Number(value).toLocaleString("zh-CN", {maximumFractionDigits: 1});

type Column = [field: string, title: string, format?: (value: Value | undefined) => string, align?: "end"];

function Records({ items, columns, empty, descriptions, sortable = false }: { items: Row[]; columns: Column[]; empty: string; descriptions?: Record<string, string>; sortable?: boolean }) {
  const sort = useReportSort();
  if (!items.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return <ReportTable<Row> id={"dashboard-detail-" + columns.map(([key])=>key).join("-")} label={columns.map(c=>c[1]).join(" / ")}
    sort={sortable ? sort : undefined} rows={sortReport(items,sort.value,["count"])} rowKey={(_,i)=>i}
    columns={columns.map(([id,header,format,align])=>({id,header,align,sortable,
      headerAccessory: !sortable && <MetricHelp label={header} description={descriptions?.[id]}/>,
      cell:row=>format ? format(row[id]) : display(row[id],id),
    }))}/>;
}

export function FailureReasons({ items }: {items: Row[]}) {
  const sort = useReportSort();
  const reasons = sortReport(items.filter(row => str(row.label)),sort.value,["count"]);
  if (!reasons.length) return <p className="text-sm text-muted-foreground">所选时段内没有业务异常记录</p>;
  return <ReportTable<Row> id="dashboard-failure-reasons" label="失败原因" sort={sort} rows={reasons} rowKey={r=>str(r.error_code)} columns={[
    {id:"label",header:"业务原因",sortable:true,cell:r=>str(r.label)},
    {id:"count",header:"发生次数",align:"end",sortable:true,headerAccessory:<MetricHelp label="发生次数"/>,cell:r=>count(r.count)},
    {id:"detail",header:"详情",cell:r=><details className="open:flex open:items-center open:gap-2">
      <summary className="cursor-pointer text-primary" aria-label={str(r.label) + "详情"}>查看详情</summary>
      <TableText>错误码：<code>{str(r.error_code)}</code></TableText></details>},
  ]}/>;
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

type MetricCard = [label: string, value: string, comparison?: ReactNode, detail?: string, trend?: ReactNode, description?: string];
export function MetricCards({ items, columns = "sm:grid-cols-4" }: { items: MetricCard[]; columns?: string }) {
  const charted = items.some(item => item[4]);
  return <dl className={`grid gap-3 ${charted ? "grid-cols-1" : "grid-cols-2"} ${columns}`}>
    {items.map(([title, value, comparison, detail, trend]) => <div key={title} className={`min-w-0 rounded-lg border bg-card px-4 py-3 ${trend ? "metric-with-trend" : ""}`}>
      <dt className="mb-1 text-xs text-muted-foreground"><MetricLabel label={title} /></dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
      {comparison && <dd className="mt-1 text-xs leading-relaxed text-muted-foreground tabular-nums" title={detail}>{comparison}</dd>}
      {trend && <dd className="metric-trend-slot">{trend}</dd>}
    </div>)}
  </dl>;
}

function OverviewMetricCards({items, samples, localPreview}: {items: MetricCard[]; samples: Row[]; localPreview: boolean}) {
  const latest = samples.at(-1);
  // Resolve tied peaks to the latest actual sample, matching the emphasized daily point.
  const peak = samples.reduce<Row | undefined>((best, sample) => sample.logged_in_count != null
    && (!best || Number(sample.logged_in_count) >= Number(best.logged_in_count)) ? sample : best, undefined);
  const units = ["人", "人", "分钟", "人", "人", "", "个", "次"];
  return <dl className="overview-metrics">
    {items.map(([title, value, comparison, detail, trend, description], index) => {
      const wide = index < 2;
      const sample = index === 0 ? latest : peak;
      return <div key={title} className={`overview-metric${wide ? " overview-metric-wide" : " overview-metric-compact"}`}>
        <dt className="overview-metric-title text-xs text-muted-foreground">{wide && <span className={index === 0 ? "overview-metric-icon-current" : "overview-metric-icon-peak"}><Icon name={index === 0 ? "activity" : "trending-up"} /></span>}<MetricLabel label={title} description={wide && localPreview
          ? metricDescriptions[title] + " 数据来源：本地演示采样。" : description} /></dt>
        <dd className="overview-metric-reading">
          <span className="overview-metric-number">{value}{value !== "—" && units[index] && <small>{units[index]}</small>}</span>
          {comparison && <span className="overview-metric-comparison" title={detail}>{comparison}</span>}
        </dd>
        {wide && <dd className="overview-metric-time">{sample?.captured_at && value !== "—"
          ? <>{index === 0 ? "采样于 " : "峰值出现于 "}<time dateTime={str(sample.captured_at)}>{new Date(str(sample.captured_at)).toLocaleString("zh-CN", {
            timeZone:"Asia/Shanghai", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23",
          })}</time></> : "暂无采样时间"}</dd>}
        {trend && <dd className={wide ? "metric-trend-slot" : "overview-compact-chart-slot"}>{trend}</dd>}
      </div>;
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

function PeriodMiniChart({label, value, previous, format, unit, today}: {
  label: string; value: number | null; previous: number | null;
  format: (value: number | null) => string; unit: string; today: boolean;
}) {
  const entries = [
    ...(previous == null ? [] : [{period: "前期", value: previous, current: false}]),
    ...(value == null ? [] : [{period: today ? "今日" : "本期", value, current: true}]),
  ];
  if (!entries.length) return <div className="overview-mini-empty">暂无可比数据</div>;
  const max = Math.max(...entries.map(entry => entry.value));
  return <div className="overview-mini-chart" role="img" aria-label={label + "：" + entries.map(entry => entry.period + " " + format(entry.value) + unit).join("；") + "。条长按已展示数值的最大值同比例显示。"}>
    {entries.map(entry => <div key={entry.period} className="overview-mini-row" data-current={entry.current} title={entry.period + " " + format(entry.value) + unit} aria-hidden="true">
      <span>{entry.period}</span>
      <div className="overview-mini-track"><i style={{width: (max > 0 ? entry.value / max * 100 : 0) + "%"}} /></div>
    </div>)}
  </div>;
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
  if (dailyLatest.length) onlineCard[4] = <MetricSparkline label="最近采样在线" points={dailyLatest} caption="每日末次采样" emphasis="latest" />;
  const cards: MetricCard[] = [onlineCard];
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
      detail = comparison.error;
    } else {
      if (previous == null) note = "前一期无可比样本";
      else {
        note = "较前一期 " + changeText(value, previous, isRate, unit);
        detail = "前一期 " + snapshotTime.format(comparison.start - (comparison.end - comparison.start) - 1)
          + " 至 " + snapshotTime.format(comparison.start - 1) + " · " + format(previous) + unit;
      }
    }
    // Aggregates compare actual period values, never an invented daily time series.
    const trend = key === "online_peak"
      ? dailyPeaks.length ? <MetricSparkline label={label} points={dailyPeaks} caption="每日在线峰值" emphasis="peak" /> : undefined
      : <PeriodMiniChart label={label} value={value} previous={previous} format={format} unit={unit} today={todayMetric} />;
    const description = key === "online_peak" ? undefined : (metricDescriptions[periodLabel] ?? "")
      + (todayMetric ? " 仅展示北京时间今日 0 点起的数据，不与前一滚动时段比较。"
        : " 右侧条形分别展示前期和本期的实际统计值，共用比例尺；缺少样本的时段不画条形。"
          + (isRate ? " 环比以百分点表示。" : ""));
    cards.push([label, format(value), note, detail, trend, description]);
  }
  return <OverviewMetricCards items={cards} samples={samples} localPreview={data.local_online_preview === true} />;
}
