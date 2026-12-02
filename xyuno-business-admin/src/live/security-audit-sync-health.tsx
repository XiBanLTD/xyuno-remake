import { Bar, ComposedChart, Line, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { str, type Row } from "./infra/api";
import { chartAxis, chartGrid, chartTooltipStyle, seriesColor } from "./shared/charts/chart-style";

const hourLabel = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false });
const dateLabel = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

export function SecurityAuditSyncHealth({ items, fillHeight = false }: { items: Row[]; fillHeight?: boolean }) {
  const points = items.map(item => ({ timestamp: Date.parse(str(item.bucket_start)), synced_count: item.synced_count }));
  const available = points.some(item => item.synced_count != null);
  return <section aria-label="每小时同步量" className={`grid min-w-0 gap-3 border-t pt-4 ${fillHeight ? "xl:flex xl:min-h-0 xl:flex-1 xl:flex-col" : ""}`}>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs"><h3 className="font-medium">同步量</h3><span className="text-muted-foreground">近24小时 · 按小时</span></div>
    {available ? <div className={`relative h-40 min-w-0 [&_.recharts-surface:focus:not(:focus-visible)]:outline-none [&_.recharts-surface:focus-visible]:outline-2 [&_.recharts-surface:focus-visible]:outline-ring ${fillHeight ? "xl:h-auto xl:min-h-48 xl:flex-1" : ""}`}>
      <div className={fillHeight ? "h-full w-full xl:absolute xl:inset-0" : "h-full w-full"}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 320, height: 160 }}>
        <ComposedChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid {...chartGrid} />
          <XAxis {...chartAxis} dataKey="timestamp" type="number" scale="time" domain={["dataMin", "dataMax"]} tickCount={4} minTickGap={30} tickFormatter={value => hourLabel.format(Number(value))} />
          <YAxis {...chartAxis} allowDecimals={false} width={32} />
          <Tooltip cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }} filterNull={false} isAnimationActive={false} contentStyle={chartTooltipStyle} labelFormatter={value => `${dateLabel.format(Number(value))}–${hourLabel.format(Number(value) + 3600000)} · 北京时间`} formatter={value => [value == null ? "暂无数据" : `${Number(value).toLocaleString("zh-CN")} 条`, "同步记录"]} />
          <Bar dataKey="synced_count" name="同步记录" fill={seriesColor(0)} fillOpacity={0.85} radius={[3, 3, 0, 0]} maxBarSize={12} isAnimationActive={false} />
          <Line type="monotone" dataKey="synced_count" name="同步量趋势" stroke={seriesColor(1)} strokeWidth={2} dot={false} activeDot={{ r: 3 }} connectNulls={false} tooltipType="none" isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
      </div>
    </div> : <p className={`grid min-h-32 place-items-center rounded-md bg-muted/20 text-xs text-muted-foreground ${fillHeight ? "xl:flex-1" : ""}`}>暂无同步量趋势数据</p>}
  </section>;
}
