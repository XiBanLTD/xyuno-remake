import { Line, LineChart, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { str, type Row } from "./api";

type Series =
  | { kind: "snapshots"; rows: Row[]; field: string }
  | { kind: "periods"; previous: number | null; current: number | null };

export function MetricSparkline({ label, series }: { label: string; series: Series }) {
  const periods = series.kind === "periods";
  const points = series.kind === "periods"
    ? [{time: 0, value: series.previous}, {time: 1, value: series.current}]
    : series.rows.map(row => ({time: Date.parse(str(row.captured_at)), value: row[series.field] == null ? null : Number(row[series.field])}));
  const samples = points.filter(p => p.value !== null).length;
  const caption = periods ? "前期 → 本期" : "快照趋势";

  return <div className="metric-sparkline" role="img" aria-label={label + " · " + caption + (samples ? "" : " · 暂无样本")}>
    {samples ? <div className="metric-sparkline-plot" aria-hidden>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{width: 80, height: 38}}>
        <LineChart data={points} accessibilityLayer={false} margin={{left:4, right:4, top:5, bottom:5}}>
          <XAxis hide type="number" dataKey="time" domain={periods ? [0, 1] : ["dataMin", "dataMax"]} />
          {/* Two-point period comparisons start at zero so the slope reflects the relative change. */}
          <YAxis hide domain={periods ? [0, "dataMax"] : ["dataMin", "dataMax"]} />
          <Line dataKey="value" type="linear" stroke="var(--chart-1)" strokeWidth={1.75}
            dot={periods || samples === 1 ? {r: 2.3, fill:"var(--chart-1)", strokeWidth:0} : false}
            activeDot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div> : <div className="metric-sparkline-empty" aria-hidden>暂无样本</div>}
    <span aria-hidden>{caption}</span>
  </div>;
}
