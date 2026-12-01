import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { str, type Row } from "../../infra/api";

const dayMs = 86_400_000;
const shanghaiDay = (time: number) => new Date(time + 8 * 3_600_000).toISOString().slice(0, 10);

/** Keep calendar gaps visible rather than moving an older sample into a missing day. */
export function dailyMetricPoints(samples: Row[], field: string, start: number, end: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
  // Report ranges end at an exclusive boundary; midnight belongs to the next report day.
  const first = Date.parse(shanghaiDay(start)), last = Date.parse(shanghaiDay(end - 1));
  const byDay = new Map(samples.map(sample => [str(sample.day), sample[field]]));
  const points: {day: string; value: number | null}[] = [];
  for (let time = Math.max(first, last - 6 * dayMs); time <= last; time += dayMs) {
    const day = new Date(time).toISOString().slice(0, 10);
    const value = byDay.get(day);
    points.push({day, value: typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null});
  }
  return points;
}

export function KpiDailyBars({label, field, samples, start, end, format, unit}: {
  label: string; field: string; samples: Row[]; start: number; end: number;
  format: (value: number | null) => string; unit: string;
}) {
  const points = dailyMetricPoints(samples, field, start, end);
  if (!points.some(point => point.value !== null)) return <div className="overview-mini-empty">暂无逐日数据</div>;
  const max = Math.max(...points.map(point => point.value ?? 0));
  const definition = field === "average_online_minutes" ? "当天有活动用户的平均在线分钟数。" : "";
  const scope = `所选区间末 ${points.length} 日，按北京时间逐日统计`;
  const width = 112, baseline = 62, step = width / points.length;
  const runs: {x: number; y: number}[][] = [];
  let run: {x: number; y: number}[] = [];
  for (const [index, point] of points.entries()) {
    if (point.value === null) {
      run = [];
      continue;
    }
    if (!run.length) runs.push(run);
    // The curve uses actual values; the bars' 4px minimum is only a visibility aid.
    run.push({x: step * (index + .5), y: baseline - (max ? point.value / max * 52 : 0)});
  }
  return <div className="overview-mini-chart" role="group"
    aria-label={`${label}，${scope}。${definition}柱图与曲线展示同一逐日数值，圆点表示零值或独立样本，空位表示无样本，缺日断线。`}>
    <svg viewBox={`0 0 ${width} 66`} aria-hidden="true" focusable="false">
      <line className="overview-mini-baseline" x1="0" x2={width} y1={baseline} y2={baseline} />
      {points.map((point, index) => {
        const x = step * (index + .5);
        if (point.value === null) return null;
        if (point.value === 0) return <circle key={point.day} className="overview-mini-zero" cx={x} cy={baseline} r="2" />;
        const height = Math.max(4, point.value / max * 52);
        return <path key={point.day} className="overview-mini-bar" d={`M${x - 4},${baseline} V${baseline - height + 4} a4,4 0 0 1 8,0 V${baseline} Z`} />;
      })}
      {runs.map((run, index) => {
        const first = run[0];
        if (run.length === 1) return <circle key={index} className="overview-mini-trend-point" cx={first.x} cy={first.y} r="2" />;
        let path = `M${first.x},${first.y}`;
        for (let i = 1; i < run.length; i++) {
          const previous = run[i - 1], current = run[i];
          const third = (current.x - previous.x) / 3;
          // Horizontal endpoint tangents join smoothly and keep each segment within its observed values.
          path += ` C${previous.x + third},${previous.y} ${current.x - third},${current.y} ${current.x},${current.y}`;
        }
        return <path key={index} className="overview-mini-trend" d={path} />;
      })}
    </svg>
    <div className="overview-mini-hit-area" style={{gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))`}}>
      {points.map(point => {
        const reading = point.value === null ? "无样本" : format(point.value) + (unit ? " " + unit.trim() : "");
        return <Tooltip key={point.day}>
          <TooltipTrigger asChild>
            <button type="button" className="overview-mini-day" data-day={point.day}
              aria-label={`${label}，${point.day}：${reading}`} />
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4} className="overview-mini-tooltip" data-metric={field}>
            {point.day.slice(5).replace("-", "/")} · {reading}
          </TooltipContent>
        </Tooltip>;
      })}
    </div>
  </div>;
}
