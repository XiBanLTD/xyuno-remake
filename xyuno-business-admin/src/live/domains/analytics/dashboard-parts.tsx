import { ListState } from "../../shared/lists/list-layout";
import { metricColor, seriesColor } from "../../shared/charts/chart-style";
import { ReportTable } from "../../shared/lists/report-table";
import { useReportSort, sortReport } from "../../shared/lists/report-sort";
import { MetricLabel } from "../../shared/metrics/metric-help";
import { useState, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cardScroll, cardTableScroll, Table, TableHeader, TableHead, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { rows, str, type Row, type Value } from "../../infra/api";
import { FailureReasons, WeightHistory } from "./dashboard-details";
export const labels: Record<string, string> = {
  online: "实时在线",
  api_success_rate: "接口成功率",
  captured_at: "采样时间",
  running_tasks: "运行任务数",
  online_peak: "区间在线峰值",
  average_online_minutes: "平均在线分钟",
  dau: "DAU",
  wau: "WAU",
  mau: "MAU",
  new_users: "新增用户",
  d1_retention: "次日留存",
  active_works: "活跃作品",
  logged_in_count: "登录在线",
  guest_count: "游客在线",
  active_sessions: "活跃会话",
  voice_playing: "声音播放",
  duration_buckets: "在线时长分布",
  feature_top: "功能 Top5",
  funnel: "转化漏斗",
  alerts: "业务异常",
  errors: "业务异常",
  heatmap: "功能 × 小时",
  sources: "新增来源",
  segments: "用户分层",
  cohorts: "新用户留存率",
  audits: "权重变更时间线",
  online_series: "在线人数",
  features: "功能使用",
  trends: "功能趋势",
  works_top: "热门作品 Top10",
  works: "作品表现",
  series: "实时曲线",
  stickiness: "粘性",
  wau_latest: "WAU",
  mau_latest: "MAU",
};
export function RefreshTime({ timestamp, interval }: { timestamp: string; interval: string }) {
  const timeZone = "Asia/Shanghai";
  const updated = new Date(timestamp);
  const today = updated.toLocaleDateString("zh-CN", { timeZone }) === new Date().toLocaleDateString("zh-CN", { timeZone });
  const day = today ? "" : updated.toLocaleDateString("zh-CN", { timeZone, month: "long", day: "numeric" }) + " ";
  const time = updated.toLocaleTimeString("zh-CN", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false });
  return <Tooltip>
    <TooltipTrigger asChild>
      <time dateTime={timestamp} tabIndex={0} className="cursor-help whitespace-nowrap rounded-sm text-xs tabular-nums text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
        更新于 {day}{time}
      </time>
    </TooltipTrigger>
    <TooltipContent side="bottom" sideOffset={4}>
      <p>数据更新于 {updated.toLocaleString("zh-CN", { timeZone, hour12: false })}</p>
      {interval && <p>每 {interval} 分钟更新</p>}
    </TooltipContent>
  </Tooltip>;
}
export function Panel({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return <section className="min-w-0 rounded-xl border bg-card text-card-foreground">
    <header className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-5 sm:pt-5">
      <h2 className="text-sm font-semibold"><MetricLabel label={title} /></h2>
      {actions}
    </header>
    <div className="min-w-0 p-4 pt-3 sm:p-5 sm:pt-3">{children}</div>
  </section>;
}
export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section className="board-section" aria-labelledby={id}>
    <header className="board-section-heading"><h2 id={id}>{title}</h2></header>
    {children}
  </section>;
}
export function ContentHeat({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return enabled ? <Section id="overview-content" title="内容热度">{children}</Section> : <>{children}</>;
}
export function HeatRanking({ title, dimension, items }: { title: string; dimension: string; items: Row[] }) {
  const ranking = useReportSort();
  const ranked = sortReport(items.map((item,i)=>({...item,rank:i+1} as Row)), ranking.value,["work_count","heat"]);
  return <Panel title={title}>
    {items.length ? <ReportTable<Row> id={"dashboard-rank-" + dimension} label={title} sort={ranking} rows={ranked}
      rowKey={item => str(item.id)} columns={[
        {id:"rank",header:"排名",align:"end",cell:item=>str(item.rank)},
        {id:"name",header:dimension,sortable:true,cell:item=>str(item.name)},
        {id:"work_count",header:"作品数",sortable:true,align:"end",cell:item=>str(item.work_count)},
        {id:"heat",header:"总热度",sortable:true,align:"end",cell:item=>str(item.heat)},
      ]}/> : <ListState compact title={`所选时段暂无${dimension}记录`} />}
  </Panel>;
}
export function WorkTrend({work, onDetails}: {work: Row; onDetails: () => void}) {
  const days = rows(work.trend_7d);
  if (!days.length) return <span className="text-muted-foreground">无记录</span>;
  const max = Math.max(1, ...days.map(day => Number(day.conversation_turns)));
  return <button type="button" onClick={onDetails} aria-label={str(work.name) + "近 7 天对话轮次明细"}
    className="inline-flex h-8 items-end gap-px rounded-sm p-1 hover:bg-muted">
    {days.map(day => <span key={str(day.day)} className="w-1.5 rounded-t-sm"
      title={str(day.day) + " · " + str(day.conversation_turns) + " 轮对话"}
      style={{background: metricColor("conversation_turns"), height: Math.max(1, Number(day.conversation_turns) / max * 22)}} />)}
  </button>;
}

export function AnalyticsDetail({
  kind,
  data,
  featureLabels,
}: {
  kind: string;
  data: Value | undefined;
  featureLabels: Record<string, string>;
}) {
  const items = rows(data);
  if (kind === "alerts" || kind === "errors") return <FailureReasons items={items} />;
  if (kind === "audits") return <WeightHistory items={items} />;
  if (kind === "cohorts")
    return (
      <div className="space-y-3">
        <div className="space-y-1 text-sm leading-relaxed text-muted-foreground">
          <p>每行是同一天注册的新用户。横着看，能看到这批人中有多少在注册后的第 1、3、7、14、30 天回来使用。每列只看对应那一天，有过活跃记录就算回访，中间几天是否使用都不影响。</p>
          <p>例如，11 月 1 日注册了 100 人，其中 20 人在 11 月 8 日回来使用，第 7 天留存率就是 20%。</p>
        </div>
        {items.length ? (
          <>
            <Table scrollWithinCard>
              <TableHeader>
                <TableRow>
                  <TableHead><MetricLabel label="注册日期" /></TableHead>
                  {["注册人数", "次日", "第 3 天", "第 7 天", "第 14 天", "第 30 天"].map((label) => (
                    <TableHead key={label} className="text-end"><MetricLabel label={label} description={label === "次日" || label.startsWith("第") ? `这批用户中，注册后${label === "次日" ? "第 1 天" : label}有活跃记录的人数 ÷ 该行注册人数。观察日结束后才显示比例。` : undefined} /></TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((r) => (
                  <TableRow key={str(r.cohort)}>
                    <TableCell>{str(r.cohort)}</TableCell>
                    <TableCell className="text-end tabular-nums">{str(r.registered)}</TableCell>
                    {["d1_rate", "d3_rate", "d7_rate", "d14_rate", "d30_rate"].map((k) => (
                      <TableCell key={k} className="text-end tabular-nums" style={{
                        backgroundColor: `color-mix(in srgb, ${metricColor("d1_retention")} ${Number(r[k] || 0) * 40}%, var(--card))`,
                      }}>
                        {r[k] == null ? "—" : `${(Number(r[k]) * 100).toFixed(1)}%`}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="text-sm text-muted-foreground">“—”表示截至数据更新时间，观察日还没过完（按北京时间）。观察日结束后才显示百分比，无人回访时显示 0.0%。</p>
          </>
        ) : <ListState compact title="所选时段暂无新注册用户" />}
      </div>
    );
  if (!items.length) return <ListState compact title="所选时段暂无记录" />;
  if (
    [
      "duration_buckets",
      "feature_top",
      "sources",
      "segments",
    ].includes(kind)
  ) {
    const metric =
      kind === "feature_top"
        ? "calls"
        : ["sources", "segments"].includes(kind)
          ? "count"
          : "value";
    const max = Math.max(1, ...items.map((r) => Number(r[metric] || 0)));
    return (
      <div className={cardScroll + " grid gap-3"}>
        {items.map((r, i) => (
          <div key={i}>
            <div className="flex justify-between gap-3 text-sm">
              <span>{str(r.label || r.source || r.segment || r.feature)}</span>
              <strong>{str(r[metric])}</strong>
            </div>
            <div className="mt-1 h-3 rounded bg-muted">
              <div
                className="h-3 rounded"
                style={{ background: kind === "feature_top" ? metricColor(str(r.feature)) : seriesColor(i), width: `${(Number(r[metric] || 0) / max) * 100}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (kind === "heatmap") return <FeatureHeatmap items={items} featureLabels={featureLabels} />;
  return null;
}

export function FeatureHeatmap({items, featureLabels}: {items: Row[]; featureLabels: Record<string,string>}) {
    const [picked, setPicked] = useState<{feature: string; hour: number}>();
    const byFeature = new Map<string, Map<number, number>>();
    let maximum = 1;
    for (const item of items) {
      const feature = str(item.feature);
      const hours = byFeature.get(feature) ?? new Map();
      const calls = Number(item.calls);
      hours.set(Number(item.hour), calls);
      byFeature.set(feature, hours);
      maximum = Math.max(maximum, calls);
    }
    const hours = Array.from({length: 24}, (_, hour) => hour);
    const features = [...byFeature.keys()];
    const active = picked && byFeature.has(picked.feature) ? picked : {feature: features[0], hour: 0};
    return <><div className={cardTableScroll + " rounded-lg border-y"}><table className="w-full text-sm">
      <thead className="bg-muted/65"><tr className="h-10 border-b"><th scope="col" className="px-2 text-left font-medium">功能 / 时</th>
        {hours.map(hour => <th scope="col" key={hour} className="px-0.5 text-muted-foreground">{hour}</th>)}
      </tr></thead>
      <tbody>{[...byFeature].map(([feature, buckets]) =>
        <tr key={feature} className="h-12 border-b last:border-0 hover:bg-muted/50"><th scope="row" className="whitespace-nowrap px-2 text-left font-medium"><span aria-hidden="true" className="me-1.5 inline-block size-2 rounded-full" style={{background: metricColor(feature)}} />{featureLabels[feature] || feature}</th>
          {hours.map(hour => {
            const calls = buckets.get(hour) ?? 0;
            const isActive = active.feature === feature && active.hour === hour;
            return <td key={hour} className="p-px"><button type="button" className="block min-w-6 rounded-sm text-center leading-6 aria-pressed:ring-1 aria-pressed:ring-primary"
              aria-label={`${featureLabels[feature] || feature} · ${hour} 时 · ${calls} 次`}
              tabIndex={isActive ? 0 : -1} aria-pressed={!!picked && isActive}
              onFocus={() => setPicked({feature, hour})} onClick={() => setPicked({feature, hour})}
              onKeyDown={event => {
                const row = features.indexOf(feature);
                const moves: Record<string,[number,number]> = {ArrowLeft:[row,hour-1], ArrowRight:[row,hour+1], ArrowUp:[row-1,hour], ArrowDown:[row+1,hour]};
                const next = moves[event.key];
                if (!next) return;
                event.preventDefault();
                event.currentTarget.closest("tbody")?.rows[next[0]]?.cells[next[1] + 1]?.querySelector("button")?.focus();
              }}
              style={{backgroundColor: `color-mix(in srgb, ${metricColor(feature)} ${calls / maximum * 45}%, var(--muted))`}}
              title={`${featureLabels[feature] || feature} · ${hour} 时 · ${calls} 次`}>{calls}</button></td>;
          })}
        </tr>)}</tbody>
    </table></div>
      <p className="mt-2 text-sm text-muted-foreground" aria-live="polite">{picked && byFeature.has(picked.feature)
        ? `${featureLabels[picked.feature] || picked.feature} · ${picked.hour}:00–${picked.hour}:59 · 所选周期累计调用 ${byFeature.get(picked.feature)?.get(picked.hour) ?? 0} 次`
        : "按小时汇总所选周期内的调用次数，颜色越深表示次数越多。"}</p>
    </>;
}
