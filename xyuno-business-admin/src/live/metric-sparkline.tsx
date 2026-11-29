import { useId } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { chartAxis, chartGrid, chartTooltipStyle } from "./chart-style";
import { str, type Row } from "./api";

type DailyPoint = { time: number; value: number | null };
const dayMs = 86_400_000;
const shortDate = new Intl.DateTimeFormat("zh-CN", {timeZone:"UTC", month:"numeric", day:"numeric"});
const fullDate = new Intl.DateTimeFormat("zh-CN", {timeZone:"UTC", year:"numeric", month:"long", day:"numeric"});
const axisCount = new Intl.NumberFormat("zh-CN", {notation:"compact", maximumFractionDigits:1});

/** Shanghai days containing real online samples; missing days remain gaps. */
export function dailyOnlineSamples(rows: Row[], mode: "latest" | "peak"): DailyPoint[] {
  const days = new Map<number, { capturedAt: number; value: number }>();
  for (const row of rows) {
    if (row.logged_in_count == null) continue;
    const capturedAt = Date.parse(str(row.captured_at));
    const value = Number(row.logged_in_count);
    if (!Number.isFinite(capturedAt) || !Number.isFinite(value)) continue;
    const time = Math.floor((capturedAt + 8 * 3_600_000) / dayMs) * dayMs;
    const prior = days.get(time);
    if (!prior || (mode === "latest" ? capturedAt > prior.capturedAt : value > prior.value))
      days.set(time, { capturedAt, value });
  }
  const dates = [...days.keys()].sort((a, b) => a - b);
  if (dates.length < 2) return [];
  const points: DailyPoint[] = [];
  for (let time = dates[0]; time <= dates.at(-1)!; time += dayMs)
    points.push({ time, value: days.get(time)?.value ?? null });
  return points;
}

export function MetricSparkline({ label, points, caption, emphasis = "latest" }: { label: string; points: DailyPoint[]; caption: string; emphasis?: "latest" | "peak" }) {
  const gradient = useId().replace(/:/g, "");
  const selected = points.reduce<DailyPoint | undefined>((best, point) => point.value != null
    && (!best || emphasis === "latest" || point.value >= best.value!) ? point : best, undefined);
  return <div className={`metric-sparkline metric-sparkline-${emphasis}`} role="group" aria-label={label + " · " + caption}>
    <div className="metric-sparkline-plot">
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{width: 240, height: 144}}>
        <AreaChart data={points} accessibilityLayer margin={{left:8, right:0, top:22, bottom:0}}>
          <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--metric-trend-color)" stopOpacity={0.3} />
            <stop offset="100%" stopColor="var(--metric-trend-color)" stopOpacity={0.02} />
          </linearGradient></defs>
          <CartesianGrid {...chartGrid} />
          <XAxis {...chartAxis} type="number" dataKey="time" domain={["dataMin", "dataMax"]}
            ticks={points.length ? [...new Set([points[0].time, points[Math.floor((points.length - 1) / 2)].time, points.at(-1)!.time])] : []}
            tickFormatter={value => shortDate.format(Number(value))} interval="preserveStartEnd" minTickGap={16} height={24} />
          <YAxis {...chartAxis} orientation="right" domain={[0, "dataMax"]} allowDecimals={false} tickCount={3} width={30}
            tickFormatter={value => axisCount.format(Number(value))} />
          <Tooltip contentStyle={chartTooltipStyle} labelFormatter={value => fullDate.format(Number(value))}
            formatter={value => [value == null ? "未采样" : Number(value).toLocaleString("zh-CN") + " 人", caption]}
            filterNull={false} cursor={{stroke:"var(--muted-foreground)", strokeDasharray:"3 3"}} />
          {selected && <ReferenceLine x={selected.time} stroke="var(--metric-trend-color)" strokeOpacity={0.5} strokeDasharray="3 4"
            label={emphasis === "peak" ? {value:selected.value?.toLocaleString("zh-CN") + " 人", position:"top", fill:"var(--foreground)", fontSize:11} : undefined} />}
          <Area dataKey="value" name={caption} type="linear" stroke="var(--metric-trend-color)" fill={`url(#${gradient})`} strokeWidth={2}
            dot={({cx, cy, payload, index}) => {
              if (payload.value == null) return <g key={payload.time} />;
              const highlighted = payload.time === selected?.time;
              const isolated = points[index - 1]?.value == null && points[index + 1]?.value == null;
              if (!highlighted && !isolated) return <g key={payload.time} />;
              const latest = highlighted && emphasis === "latest";
              return <g key={payload.time}>
                {latest && <circle cx={cx} cy={cy} r={8.5} fill="var(--metric-trend-color)" fillOpacity={0.2} data-metric-halo="latest" />}
                <circle cx={cx} cy={cy} r={highlighted ? 4.5 : 2.5}
                data-metric-point={highlighted ? emphasis : "ordinary"} data-value={payload.value} data-time={payload.time}
                fill={highlighted && !latest ? "var(--card)" : "var(--metric-trend-color)"}
                stroke={latest ? "var(--card)" : "var(--metric-trend-color)"} strokeWidth={2} />
              </g>;
            }} connectNulls={false}
            activeDot={{r:4, stroke:"var(--card)", strokeWidth:2}} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
    <span>{caption}</span>
    <span className="sr-only">可聚焦图表后使用左右方向键查看每日日期和在线人数，缺少采样的日期不连线。</span>
  </div>;
}
