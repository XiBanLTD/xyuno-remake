import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { str, type Row } from "./infra/api";
import { chartAxis, chartGrid, chartTooltipStyle, seriesColor } from "./shared/charts/chart-style";

export function SecurityAuditLocalHealth({ items, period = "近30天" }: { items: Row[]; period?: string }) {
  const points = items.map(item => ({ ...item, date: str(item.date) }));
  return <section aria-label="本地记录时间分布" className="grid min-w-0 gap-3 border-t pt-4">
    <div className="flex flex-wrap justify-between gap-2 text-xs"><h3 className="font-medium">本地记录时间分布</h3><span className="text-muted-foreground">{period} · 北京时间 · 按日</span></div>
    {points.length ? <div className="h-48 min-w-0"><ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 320, height: 192 }}><BarChart data={points} accessibilityLayer margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
      <CartesianGrid {...chartGrid} /><XAxis {...chartAxis} dataKey="date" tickFormatter={value => String(value).slice(5)} minTickGap={24} /><YAxis {...chartAxis} width={32} allowDecimals={false} />
      <Tooltip isAnimationActive={false} contentStyle={chartTooltipStyle} formatter={(value, name) => [`${Number(value).toLocaleString("zh-CN")} 条`, name]} labelFormatter={value => `${value} · 记录时间（北京时间）`} />
      <Bar dataKey="historical_count" name="历史记录" stackId="source" fill={seriesColor(0)} isAnimationActive={false} /><Bar dataKey="synthetic_count" name="脱敏模拟" stackId="source" fill={seriesColor(1)} isAnimationActive={false} /><Bar dataKey="other_count" name="其他来源" stackId="source" fill={seriesColor(2)} isAnimationActive={false} />
    </BarChart></ResponsiveContainer></div> : <p className="grid min-h-32 place-items-center rounded-md bg-muted/20 text-xs text-muted-foreground">所选时段暂无本地记录</p>}
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">{["历史记录", "脱敏模拟", "其他来源"].map((name, index) => <span key={name} className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: seriesColor(index) }} />{name}</span>)}</div>
    <p className="text-xs leading-5 text-muted-foreground">按库内记录时间归集；模拟记录使用场景时间。此图不表示云端同步量或实际导入时刻，缺少记录的日期不推断云端无检测。</p>
  </section>;
}
