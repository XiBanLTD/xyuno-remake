import { Line, LineChart, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { str, type Row } from "./api";

type DailyPoint = { time: number; value: number | null };
const dayMs = 86_400_000;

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
  const selected = points.reduce<DailyPoint | undefined>((best, point) => point.value != null
    && (!best || emphasis === "latest" || point.value >= best.value!) ? point : best, undefined);
  return <div className="metric-sparkline" role="img" aria-label={label + " · " + caption}>
    <div className="metric-sparkline-plot" aria-hidden>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{width: 160, height: 72}}>
        <LineChart data={points} accessibilityLayer={false} margin={{left:7, right:7, top:7, bottom:7}}>
          <XAxis hide type="number" dataKey="time" domain={["dataMin", "dataMax"]} />
          <YAxis hide domain={[0, "dataMax"]} />
          <Line dataKey="value" type="linear" stroke="var(--chart-1)" strokeOpacity={0.55} strokeWidth={1.75}
            dot={({cx, cy, payload}) => {
              if (payload.value == null) return <g key={payload.time} />;
              const highlighted = payload.time === selected?.time;
              return <circle key={payload.time} cx={cx} cy={cy} r={highlighted ? 4 : 1.75}
                data-metric-point={highlighted ? emphasis : "ordinary"} data-value={payload.value} data-time={payload.time}
                fill="var(--chart-1)" fillOpacity={highlighted ? 1 : 0.25}
                stroke={highlighted ? "var(--card)" : "none"} strokeWidth={2} />;
            }} connectNulls={false}
            activeDot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
    <span aria-hidden>{caption}</span>
  </div>;
}
