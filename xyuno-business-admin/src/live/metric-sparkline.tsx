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

export function MetricSparkline({ label, points, caption }: { label: string; points: DailyPoint[]; caption: string }) {
  return <div className="metric-sparkline" role="img" aria-label={label + " · " + caption}>
    <div className="metric-sparkline-plot" aria-hidden>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{width: 80, height: 38}}>
        <LineChart data={points} accessibilityLayer={false} margin={{left:4, right:4, top:5, bottom:5}}>
          <XAxis hide type="number" dataKey="time" domain={["dataMin", "dataMax"]} />
          <YAxis hide domain={[0, "dataMax"]} />
          <Line dataKey="value" type="linear" stroke="var(--chart-1)" strokeWidth={1.75}
            dot={{r:2, fill:"var(--chart-1)", strokeWidth:0}} connectNulls={false}
            activeDot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
    <span aria-hidden>{caption}</span>
  </div>;
}
