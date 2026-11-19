import { type ReactNode } from "react";
import { MetricSparkline } from "./metric-sparkline";
import { Table, TableHeader, TableHead, TableBody, TableCell, TableRow } from "@/components/ui/table";
import type { OverviewComparison } from "./overview-comparison";
import { object, rows, str, type Row, type Value } from "./api";
import { display } from "./components";

export const percent = (value: Value | undefined) =>
  value == null ? "—" : (Number(value) * 100).toFixed(1) + "%";
const multiplier = (value: Value | undefined) =>
  value == null ? "—" : Number(value) / 10000 + " 倍";
const count = (value: Value | undefined) =>
  value == null ? "—" : Number(value).toLocaleString("zh-CN", {maximumFractionDigits: 1});

type Column = [field: string, title: string, format?: (value: Value | undefined) => string];

function Records({ items, columns, empty }: { items: Row[]; columns: Column[]; empty: string }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return <Table>
    <TableHeader><TableRow>{columns.map(([key, title]) => <TableHead key={key}>{title}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{items.map((row, i) => <TableRow key={i}>{columns.map(([key,,format]) => (
      <TableCell key={key} className="max-w-64 whitespace-normal break-words">
        {format ? format(row[key]) : display(row[key], key)}
      </TableCell>
    ))}</TableRow>)}</TableBody>
  </Table>;
}

export function FailureReasons({ items }: {items: Row[]}) {
  return <Records items={items} empty="所选时段内没有失败记录" columns={[
    ["error_code", "错误码", value => str(value) || "未记录错误码"], ["count", "发生次数", count],
  ]} />;
}

export function TaskSummary({ items }: {items: Row[]}) {
  const states: Record<string,string> = {
    pending: "待执行", running: "运行中", completed: "已完成", failed: "失败", cancelled: "已取消",
  };
  return <Records items={items} empty="所选时段内没有任务记录" columns={[
    ["status", "任务状态", value => states[str(value)] ?? display(value)], ["count", "任务数", count],
  ]} />;
}

export function Latencies({ items }: {items: Row[]}) {
  return <Records items={items} empty="暂无耗时采样" columns={[
    ["label", "功能"], ["average_ms", "平均耗时（毫秒）", count], ["p95_ms", "P95 耗时（毫秒）", count],
  ]} />;
}

export function WeightHistory({ items, showWork = true }: {items: Row[]; showWork?: boolean}) {
  const columns: Column[] = [
    ["created_at", "时间"],
    ["action", "操作", value => value === "boost" ? "加精" : value === "revoke" ? "撤销加精" : display(value)],
    ["old_multiplier_bps", "原权重", multiplier], ["new_multiplier_bps", "新权重", multiplier],
    ["reason", "调整原因"], ["actor_id", "操作人"],
  ];
  if (showWork) columns.splice(1, 0, ["publication_id", "作品 ID"]);
  return <Records items={items} columns={columns} empty="暂无权重变更" />;
}

type MetricCard = [label: string, value: string, comparison?: string, detail?: string, trend?: ReactNode];
export function MetricCards({ items, columns = "sm:grid-cols-4" }: { items: MetricCard[]; columns?: string }) {
  const charted = items.some(item => item[4]);
  return <dl className={`grid gap-3 ${charted ? "grid-cols-1" : "grid-cols-2"} ${columns}`}>
    {items.map(([title, value, comparison, detail, trend]) => <div key={title} className={`min-w-0 rounded-lg border bg-card px-4 py-3 ${trend ? "metric-with-trend" : ""}`}>
      <dt className="mb-1 text-xs text-muted-foreground">{title}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
      {comparison && <dd className="mt-1 text-xs leading-relaxed text-muted-foreground tabular-nums" title={detail}>{comparison}</dd>}
      {trend && <dd className="metric-trend-slot">{trend}</dd>}
    </div>)}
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
    <section><h3 className="mb-2 font-medium">互动来源</h3><Records items={rows(work.interaction_sources)}
      columns={[["source", "来源"], ["count", "互动次数", count]]} empty="暂无来源记录" /></section>
    <section><h3 className="mb-2 font-medium">近 7 天互动</h3><Records items={rows(work.trend_7d)}
      columns={[["day", "日期"], ["conversation_turns", "对话轮次", count], ["likes", "点赞", count], ["collections", "收藏", count]]}
      empty="近 7 天没有互动记录" /></section>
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
  ["voice_playing", "声音播放", "个"], ["running_tasks", "运行中任务", "个"],
];

function snapshotCard(samples: Row[], key: string, title: string, unit: string): MetricCard {
  const latest = samples.at(-1);
  const prior = samples.at(-2);
  if (latest?.[key] == null) return [title, "—", "暂无快照"];
  const current = Number(latest[key]);
  const asOf = snapshotTime.format(new Date(str(latest.captured_at)));
  if (prior?.[key] == null) return [title, count(current), "暂无上一快照", "最近快照 " + asOf + "（上海时间）"];
  return [title, count(current), "较上次快照 " + changeText(current, Number(prior[key]), false, unit),
    "最近快照 " + asOf + "，上次快照 " + snapshotTime.format(new Date(str(prior.captured_at))) + " · " + count(prior[key]) + unit + "（上海时间）"];
}

const periodFields = [
  ["online_peak", "区间在线峰值", "人"], ["average_online_minutes", "平均在线分钟", " 分钟"],
  ["dau", "DAU", "人"], ["new_users", "新增用户", "人"], ["d1_retention", "次日留存", ""],
  ["active_works", "活跃作品", " 个"], ["api_success_rate", "接口成功率", ""],
];
function metricValue(response: Row, key: string) {
  const value = object(response.kpis)[key];
  if (value == null) return null;
  if (key === "online_peak" && !rows(response.online_series).length) return null;
  if (key === "average_online_minutes" && !rows(response.duration_buckets).some(bucket => Number(bucket.value) > 0)) return null;
  const samples = object(response.kpi_samples);
  if (key === "d1_retention" && (samples[key] === 0 || (samples[key] == null && Number(value) === 0))) return null;
  if (key === "api_success_rate" && (samples[key] === 0 || (samples[key] == null && !rows(response.feature_top).length))) return null;
  return Number(value);
}

export function DashboardIndicators({view, data, comparison}: {view: string; data: Row; comparison: OverviewComparison}) {
  if (view === "realtime") {
    const samples = rows(data.series);
    return <MetricCards columns="@3xl:grid-cols-5" items={snapshotFields.map(([key, label, unit]) => snapshotCard(samples, key, label, unit))} />;
  }
  const samples = rows(data.online_series);
  const onlineCard = snapshotCard(samples, "logged_in_count", "实时在线", "人");
  onlineCard[4] = <MetricSparkline label="实时在线" series={{kind:"snapshots", rows:samples, field:"logged_in_count"}} />;
  const cards: MetricCard[] = [onlineCard];
  for (const [key, label, unit] of periodFields) {
    const value = metricValue(data, key);
    const isRate = key === "d1_retention" || key === "api_success_rate";
    const format = isRate ? percent : count;
    const previous = comparison.data && metricValue(comparison.data, key);
    let note: string, detail: string | undefined;
    if (value == null) note = "本期无可比样本";
    else if (comparison.loading) note = "正在读取前一期…";
    else if (comparison.error) {
      note = "环比暂不可用";
      detail = comparison.error;
    } else {
      if (previous == null) note = "前一期无可比样本";
      else {
        note = "较前一期 " + changeText(value, previous, isRate, unit);
        detail = "前一期 " + snapshotTime.format(comparison.start - (comparison.end - comparison.start) - 1)
          + " 至 " + snapshotTime.format(comparison.start - 1) + "（上海时间） · " + format(previous) + unit;
      }
    }
    cards.push([label, format(value), note, detail,
      <MetricSparkline label={label} series={{kind:"periods", previous, current:value}} />]);
  }
  return <MetricCards columns="@[27rem]:grid-cols-2 @[56rem]:grid-cols-4" items={cards} />;
}
