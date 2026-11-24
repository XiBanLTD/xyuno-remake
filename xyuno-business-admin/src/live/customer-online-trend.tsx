import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Row } from "./api";

const dayMs = 86_400_000;
type Sample = { time: number; duration: number | null };

function points(days: Row[]): Sample[] {
  const ordered = days.flatMap(({ day, active_ms }) =>
    typeof day === "string" && Number.isFinite(Date.parse(day)) && typeof active_ms === "number" && Number.isFinite(active_ms) && active_ms >= 0
      ? [{ time: Date.parse(day), duration: active_ms }] : []
  ).sort((a, b) => a.time - b.time);
  const samples: Sample[] = [];
  for (const point of ordered) {
    const previous = samples.at(-1);
    // A missing day breaks the line. It has no measured duration.
    if (previous && point.time - previous.time > dayMs) samples.push({ time: previous.time + dayMs, duration: null });
    samples.push(point);
  }
  return samples;
}

function durationLabel(ms: number) {
  const hours = Math.floor(ms / 3_600_000), minutes = Math.floor(ms % 3_600_000 / 60_000);
  const seconds = (ms % 60_000) / 1000;
  return [hours && hours + " 小时", minutes && minutes + " 分钟", (seconds > 0 || !ms) && seconds + " 秒"].filter(Boolean).join(" ");
}
function axisLabel(ms: number) {
  if (!ms) return "0";
  if (ms < 60_000) return +(ms / 1000).toFixed(2) + " 秒";
  if (ms < 3_600_000) return +(ms / 60_000).toFixed(1) + " 分";
  return +(ms / 3_600_000).toFixed(1) + " 时";
}
const fullDate = (time: number) => new Date(time).toISOString().slice(0, 10);

export function CustomerOnlineTrend({ days }: { days: Row[] }) {
  const data = points(days);
  const dates = data.filter(point => point.duration !== null).map(point => point.time);
  const only = dates.length === 1;
  return <section aria-label="每日在线时长" className="grid min-w-0 gap-2">
    <h3 className="text-sm font-semibold">每日在线时长</h3>
    {dates.length ? <div className="min-w-0 rounded-lg border px-2 pt-3">
      <ul className="sr-only" aria-label="按日在线时长">{data.map(({time,duration}) => duration !== null &&
        <li key={time}><time dateTime={fullDate(time)}>{fullDate(time)}</time> {durationLabel(duration)}</li>)}</ul>
      <ResponsiveContainer width="100%" height={170} minWidth={0}>
        <LineChart data={data} accessibilityLayer aria-label="每日在线时长曲线" margin={{left:0,right:16,top:6,bottom:0}}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
          <XAxis type="number" scale="time" dataKey="time" ticks={dates} minTickGap={32}
            domain={only ? [dates[0] - dayMs / 2, dates[0] + dayMs / 2] : ["dataMin","dataMax"]}
            tickFormatter={n=>fullDate(n).slice(5)} tick={{fontSize:11,fill:"var(--muted-foreground)"}} tickLine={false} />
          <YAxis domain={[0, "auto"]} width="auto" tickFormatter={axisLabel} tickLine={false} axisLine={false}
            tick={{fontSize:11,fill:"var(--muted-foreground)"}} />
          <Tooltip isAnimationActive={false} labelFormatter={n=>fullDate(Number(n))}
            formatter={value=>[durationLabel(Number(value)), "在线时长"]}
            contentStyle={{background:"var(--popover)",color:"var(--popover-foreground)",borderColor:"var(--border)",fontSize:12}} />
          <Line type="linear" dataKey="duration" name="在线时长" stroke="var(--chart-1)" strokeWidth={2}
            connectNulls={false} dot={{r:only ? 4 : 2,fill:"var(--chart-1)",strokeWidth:0}} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div> : <p className="text-sm text-muted-foreground">暂无每日在线记录</p>}
  </section>;
}
