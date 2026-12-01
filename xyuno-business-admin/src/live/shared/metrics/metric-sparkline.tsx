import { useId, useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { chartAxis, chartGrid, chartTooltipStyle } from "../charts/chart-style";
import { str, type Row } from "../../infra/api";
import "./metric-sparkline.css";

type DailyPoint = { time: number; value: number | null };
export type DailyOnlineStats = {time: number; latest: number | null; min: number | null; max: number | null};
type DisplayMode = "trend" | "compare" | "range";
const modes: [DisplayMode, string][] = [["trend", "趋势"], ["compare", "柱线对照"], ["range", "采样范围"]];
const dayMs = 86_400_000;
const shortDate = new Intl.DateTimeFormat("zh-CN", {timeZone:"UTC", month:"numeric", day:"numeric"});
const fullDate = new Intl.DateTimeFormat("zh-CN", {timeZone:"UTC", year:"numeric", month:"long", day:"numeric"});
const axisCount = new Intl.NumberFormat("zh-CN", {notation:"compact", maximumFractionDigits:1});

/** Shanghai calendar days from actual samples; unobserved days retain null values. */
export function dailyOnlineStats(rows: Row[]): DailyOnlineStats[] {
  const days = new Map<number, {capturedAt: number; latest: number; min: number; max: number}>();
  for (const row of rows) {
    if (row.logged_in_count == null) continue;
    const capturedAt = Date.parse(str(row.captured_at)), value = Number(row.logged_in_count);
    if (!Number.isFinite(capturedAt) || !Number.isFinite(value) || value < 0) continue;
    const time = Math.floor((capturedAt + 8 * 3_600_000) / dayMs) * dayMs;
    const prior = days.get(time);
    days.set(time, prior ? {capturedAt: Math.max(capturedAt, prior.capturedAt),
      latest: capturedAt > prior.capturedAt ? value : prior.latest, min: Math.min(value, prior.min), max: Math.max(value, prior.max)}
      : {capturedAt, latest:value, min:value, max:value});
  }
  const dates = [...days.keys()].sort((a,b)=>a-b);
  if (!dates.length) return [];
  const points: DailyOnlineStats[] = [];
  for (let time = dates[0]; time <= dates.at(-1)!; time += dayMs) {
    const day = days.get(time);
    points.push({time, latest:day?.latest ?? null, min:day?.min ?? null, max:day?.max ?? null});
  }
  return points;
}

export function dailyOnlineSamples(rows: Row[], mode: "latest" | "peak"): DailyPoint[] {
  return dailyOnlineStats(rows).map(point=>({time:point.time, value:mode === "latest" ? point.latest : point.max}));
}

export function MetricSparkline({ label, points, caption, emphasis = "latest", dailyStats }: {
  label: string; points: DailyPoint[]; caption: string; emphasis?: "latest" | "peak"; dailyStats?: DailyOnlineStats[];
}) {
  const gradient = useId().replace(/:/g, "");
  const [mode, setMode] = useState<DisplayMode>("trend");
  const stats = new Map(dailyStats?.map(point=>[point.time, point]));
  const chartPoints = points.map(point=> {
    const day = stats.get(point.time);
    return {...point, latest:day?.latest ?? null, peak:day?.max ?? null,
      range:day?.min != null && day.max != null ? [day.min, day.max] : null, min:day?.min ?? null, max:day?.max ?? null};
  });
  const selected = points.reduce<DailyPoint | undefined>((best, point) => point.value != null
    && (!best || emphasis === "latest" || point.value >= best.value!) ? point : best, undefined);
  const plotId = `metric-plot-${gradient}`;
  const drawPoint = ({cx, cy, payload, index}: {cx?: number; cy?: number; payload?: DailyPoint; index?: number}) => {
    if (!payload || payload.value == null || index == null) return <g key={index} />;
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
  };
  return <div className={`metric-sparkline metric-sparkline-${emphasis}`} role="group" aria-label={label + " · " + caption} data-display={mode}>
    {dailyStats && <div className="metric-sparkline-modes" role="group" aria-label={label + "图表显示方案"}>
      {modes.map(([value, title])=><Button key={value} size="sm" variant="ghost" type="button" aria-pressed={mode === value}
        aria-controls={plotId} data-chart-mode={value} onClick={()=>setMode(value)}>{title}</Button>)}
    </div>}
    <div className="metric-sparkline-plot" id={plotId}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{width: 240, height: 144}}>
        <ComposedChart key={mode} data={chartPoints} accessibilityLayer margin={{left:8, right:0, top:22, bottom:0}} barSize={10}>
          <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--metric-trend-color)" stopOpacity={0.3} />
            <stop offset="100%" stopColor="var(--metric-trend-color)" stopOpacity={0.02} />
          </linearGradient></defs>
          <CartesianGrid {...chartGrid} />
          <XAxis {...chartAxis} type="number" dataKey="time" domain={points.length === 1 ? [points[0].time - dayMs / 2, points[0].time + dayMs / 2] : ["dataMin", "dataMax"]}
            padding={{left:8,right:8}}
            ticks={points.length ? [...new Set([points[0].time, points[Math.floor((points.length - 1) / 2)].time, points.at(-1)!.time])] : []}
            tickFormatter={value => shortDate.format(Number(value))} interval="preserveStartEnd" minTickGap={16} height={24} />
          <YAxis {...chartAxis} orientation="right" domain={[0, (max: number)=>max || 1]} allowDecimals={false} tickCount={3} width={30}
            tickFormatter={value => axisCount.format(Number(value))} />
          <Tooltip content={({active,payload,label:day})=> {
            if (!active || day == null) return null;
            const point = payload?.[0]?.payload as typeof chartPoints[number] | undefined;
            if (!point) return null;
            const reading = (value: number | null)=>value == null ? "未采样" : value.toLocaleString("zh-CN") + " 人";
            return <div className="metric-sparkline-tooltip" style={chartTooltipStyle}>
              <div>{fullDate.format(Number(day))}</div>
              {mode === "compare" ? <><div>日峰值：{reading(point.peak)}</div><div>日末采样：{reading(point.latest)}</div></>
                : mode === "range" ? <><div>日采样范围：{point.min == null ? "未采样" : `${point.min.toLocaleString("zh-CN")}–${point.max?.toLocaleString("zh-CN")} 人`}</div><div>{caption}：{reading(point.value)}</div></>
                  : <div>{caption}：{reading(point.value)}</div>}
            </div>;
          }} filterNull={false} cursor={{stroke:"var(--muted-foreground)", strokeDasharray:"3 3"}} />
          {mode !== "compare" && selected && <ReferenceLine x={selected.time} stroke="var(--metric-trend-color)" strokeOpacity={0.5} strokeDasharray="3 4"
            label={emphasis === "peak" ? {value:selected.value?.toLocaleString("zh-CN") + " 人", position:"top", fill:"var(--foreground)", fontSize:11} : undefined} />}
          {mode === "trend" && <Area dataKey="value" name={caption} type="linear" stroke="var(--metric-trend-color)" fill={`url(#${gradient})`} strokeWidth={2}
            dot={drawPoint} connectNulls={false} activeDot={{r:4, stroke:"var(--card)", strokeWidth:2}} isAnimationActive={false} />}
          {mode === "compare" && <Bar dataKey="peak" name="日峰值" fill="var(--metric-peak-color)" fillOpacity={.45} radius={[3,3,0,0]} isAnimationActive={false} />}
          {mode === "range" && <Area dataKey="range" name="日采样范围" type="linear" stroke="var(--metric-trend-color)" strokeOpacity={.3}
            fill="var(--metric-trend-color)" fillOpacity={.2} connectNulls={false} activeDot={false} isAnimationActive={false} />}
          {mode === "range" && chartPoints.map((point,index)=>point.min != null && point.max != null
            && points[index-1]?.value == null && points[index+1]?.value == null
            ? <ReferenceLine key={point.time} segment={[{x:point.time,y:point.min},{x:point.time,y:point.max}]} stroke="var(--metric-trend-color)" strokeOpacity={.4} strokeWidth={6} /> : null)}
          {mode !== "trend" && <Line dataKey={mode === "compare" ? "latest" : "value"} name={mode === "compare" ? "日末采样" : caption} type="linear"
            stroke={mode === "compare" ? "var(--metric-latest-color)" : "var(--metric-trend-color)"} strokeWidth={2}
            dot={mode === "compare" ? {r:2, fill:"var(--metric-latest-color)", strokeWidth:0} : drawPoint}
            activeDot={{r:4,stroke:"var(--card)",strokeWidth:2}} connectNulls={false} isAnimationActive={false} />}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    {mode === "compare" ? <div className="metric-sparkline-legend"><span data-encoding="peak">柱 · 日峰值</span><span data-encoding="latest">线 · 日末采样</span></div>
      : mode === "range" ? <div className="metric-sparkline-legend"><span data-encoding="range">带 · 日最小–最大</span><span>线 · {caption}</span></div> : <span>{caption}</span>}
    <span className="sr-only">可聚焦图表后使用左右方向键查看每日日期和在线人数，缺少采样的日期不连线。</span>
  </div>;
}
