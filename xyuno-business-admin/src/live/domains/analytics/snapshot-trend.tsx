import { SnapshotRangePicker, emptySnapshotRange, type SnapshotRange } from "./snapshot-time-picker";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { MetricHelp } from "../../shared/metrics/metric-help";
import { useState, type CSSProperties } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PeriodTargets } from "./dashboard-trend";
import { chartAxis, chartGrid, formatCount, metricColor } from "../../shared/charts/chart-style";
import "./snapshot-trend.css";

type Point = { time: string; current?: number; previous?: number };
type Props = {
  points: Point[]; metric?: string; label: string; unit: string; hourly: boolean;
  linked: boolean; compare: boolean; comparing: boolean; issue: string;
  start: number; end: number; bucketMs: number;
  viewRange?: SnapshotRange; onRangeChange?: (range: SnapshotRange) => void;
  selectedTime?: string; onSelectTime?: (time: string) => void;
  hovering?: boolean; onHoverChange?: (hovering: boolean) => void;
};

const dayFormat = new Intl.DateTimeFormat("zh-CN", { timeZone:"Asia/Shanghai", month:"2-digit", day:"2-digit" });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { timeZone:"Asia/Shanghai", month:"2-digit", day:"2-digit",
  hour:"2-digit", minute:"2-digit", hour12:false });

export function SnapshotTrend({points, metric = "logged_in_count", label, unit, hourly, linked, compare, comparing, issue, start, end, bucketMs, viewRange, onRangeChange, selectedTime, onSelectTime, hovering, onHoverChange}: Props) {
  const [localRange, setLocalRange] = useState(emptySnapshotRange);
  const range = viewRange ?? localRange;
  const changeRange = onRangeChange ?? setLocalRange;
  const visiblePoints = points.filter(point => (!range.start || point.time >= range.start) && (!range.end || point.time <= range.end));
  const [pinned, setPinned] = useState("");
  const [localHovering, setLocalHovering] = useState(false);
  const isHovering = hovering ?? localHovering;
  const selectTime = onSelectTime ?? setPinned;
  const changeHover = onHoverChange ?? setLocalHovering;
  const [hidden, setHidden] = useState<"current" | "previous" | null>(null);
  const format = (date: string) => (hourly ? timeFormat : dayFormat).format(Date.parse(date));
  const byTime = new Map(visiblePoints.map(point => [point.time, point]));
  const currentData = points.some(point => point.current != null);
  const priorData = compare && points.some(point => point.previous != null);
  const showCurrent = currentData && (!priorData || hidden !== "current");
  const showPrior = priorData && (!currentData || hidden !== "previous");
  const value = (n?: number) => n == null ? "无快照" : n.toLocaleString() + " " + unit;
  function explain(point: Point) {
    const from = Date.parse(point.time);
    const shift = end - start + 1;
    return <>
      <b>{format(point.time)} · {label}峰值</b>
      {showCurrent && <div data-period="current">本期　{value(point.current)}</div>}
      {showPrior && <div data-period="previous">前期　{value(point.previous)}
        <small>{timeFormat.format(Math.max(start, from) - shift)} — {timeFormat.format(Math.min(end, from + bucketMs - 1) - shift)}</small>
      </div>}
    </>;
  }
  const selected = byTime.get(selectedTime ?? pinned);
  const dense = visiblePoints.length > 32;
  return <section className="snapshot-trend-panel" data-metric={metric} style={{"--snapshot-color": metricColor(metric)} as CSSProperties}>
    <header><h2>{label}趋势<MetricHelp label={label + "趋势"} description={`每个点取对应${hourly ? "小时" : "日期"}内“${label}”的最高快照值。前一期是紧邻本期的同等时长区间；缺少采样的时段显示为空缺。`} /></h2><small>按{hourly ? "小时" : "日"}显示快照峰值</small></header>
    {currentData || priorData ? <>
      <div className="board-key snapshot-trend-legend">
        <button type="button" aria-pressed={showCurrent} disabled={!currentData || !showPrior}
          onClick={() => setHidden(showCurrent ? "current" : null)}>● 本期{!currentData && "（无快照）"}</button>
        {compare && <button type="button" aria-pressed={showPrior} disabled={!priorData || !showCurrent}
          onClick={() => setHidden(showPrior ? "previous" : null)}>● 前期{comparing ? <DeferredLoading>（读取中）</DeferredLoading> : issue ? "（无法比较）" : !priorData && "（无快照）"}</button>}
      </div>
      <div className="snapshot-trend-plot" onMouseEnter={() => changeHover(true)} onMouseLeave={() => changeHover(false)}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart key={linked ? "linked" : "independent"} data={visiblePoints} accessibilityLayer={false}
            syncId={linked ? "online-snapshots" : undefined} syncMethod="value" margin={{left:0,right:12,top:12,bottom:4}}>
            <CartesianGrid {...chartGrid} />
            <XAxis {...chartAxis} dataKey="time" minTickGap={38} interval="preserveStartEnd" tickFormatter={format} tickMargin={8} />
            <YAxis {...chartAxis} allowDecimals={false} width="auto" tickFormatter={formatCount} />
            <Tooltip active={selected && !isHovering ? false : undefined} filterNull={false} isAnimationActive={false} wrapperStyle={{pointerEvents:"none",zIndex:5}}
              content={({active,label: time}) => {
                const point = active && byTime.get(String(time));
                return point ? <div className="board-trend-tip">{explain(point)}</div> : null;
              }}/>
            {showPrior && <Area type="linear" dataKey="previous" name="前期"
              dot={({cx,cy,payload,index}) => payload.previous == null || (dense && (visiblePoints[index - 1]?.previous != null || visiblePoints[index + 1]?.previous != null))
                ? <g key={payload.time}/> : <circle key={payload.time} cx={cx} cy={cy} r={2} fill="var(--muted-foreground)" data-snapshot-dot="previous"/>}
              activeDot={{r:4}} stroke="var(--muted-foreground)" connectNulls={false}
              strokeDasharray="4 4" fill="transparent" isAnimationActive={false}/>}
            {showCurrent && <Area type="linear" dataKey="current" name={"本期" + label}
              dot={({cx,cy,payload,index}) => payload.current == null || (dense && (visiblePoints[index - 1]?.current != null || visiblePoints[index + 1]?.current != null))
                ? <g key={payload.time}/> : <circle key={payload.time} cx={cx} cy={cy} r={2} fill="var(--snapshot-color)" data-snapshot-dot="current"/>}
              activeDot={{r:4}} stroke="var(--snapshot-color)" connectNulls={false}
              fill="var(--snapshot-color)" fillOpacity={0.06} strokeWidth={2} isAnimationActive={false}/>}
            {selected && !isHovering && <ReferenceLine x={selected.time} stroke="var(--foreground)" strokeDasharray="3 3"/>}
            <PeriodTargets periods={[...byTime.keys()]} onPick={time => { selectTime(selected?.time === time ? "" : time); changeHover(false); }}/>
          </AreaChart>
        </ResponsiveContainer>
        {selected && !isHovering && <div className="board-trend-tip snapshot-trend-selection" aria-live="polite">{explain(selected)}</div>}
      </div>
      {!linked && <div className="snapshot-trend-picker"><span>查看范围</span>
        <SnapshotRangePicker times={points.map(point => point.time)} value={range}
          hourly={hourly} label={label} onChange={next => { changeRange(next); selectTime(""); changeHover(false); }} />
      </div>}
    </> : <p className="board-no-data">{compare && comparing ? <DeferredLoading>正在读取前期快照…</DeferredLoading> : "所选时段暂无在线快照"}</p>}
  </section>;
}
