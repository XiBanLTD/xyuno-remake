import { SelectControl } from '@xinyuzhou/admin-ui'
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { MetricHelp } from "./metric-help";
import { useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PeriodTargets } from "./dashboard-trend";

type Point = { time: string; current?: number; previous?: number };
type Props = {
  points: Point[]; label: string; unit: string; hourly: boolean;
  linked: boolean; compare: boolean; comparing: boolean; issue: string;
  start: number; end: number; bucketMs: number;
};

const dayFormat = new Intl.DateTimeFormat("zh-CN", { timeZone:"Asia/Shanghai", month:"2-digit", day:"2-digit" });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { timeZone:"Asia/Shanghai", month:"2-digit", day:"2-digit",
  hour:"2-digit", minute:"2-digit", hour12:false });

export function SnapshotTrend({points, label, unit, hourly, linked, compare, comparing, issue, start, end, bucketMs}: Props) {
  const [pinned, setPinned] = useState("");
  const [hidden, setHidden] = useState<"current" | "previous" | null>(null);
  const format = (date: string) => (hourly ? timeFormat : dayFormat).format(Date.parse(date));
  const byTime = new Map(points.map(point => [point.time, point]));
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
      {showCurrent && <div>本期　{value(point.current)}</div>}
      {showPrior && <div>前期　{value(point.previous)}
        <small>{timeFormat.format(Math.max(start, from) - shift)} — {timeFormat.format(Math.min(end, from + bucketMs - 1) - shift)}</small>
      </div>}
    </>;
  }
  const selected = byTime.get(pinned);
  return <section className="board-panel">
    <header><h2>{label}趋势<MetricHelp label={label + "趋势"} description={`每个点取对应${hourly ? "小时" : "日期"}内“${label}”的最高快照值。前一期是紧邻本期的同等时长区间；缺少采样的时段显示为空缺。`} /></h2><small>按{hourly ? "小时" : "日"}显示快照峰值</small></header>
    {currentData || priorData ? <>
      <div className="board-key">
        <button type="button" aria-pressed={showCurrent} disabled={!currentData || !showPrior}
          onClick={() => setHidden(showCurrent ? "current" : null)}>● 本期{!currentData && "（无快照）"}</button>
        {compare && <button type="button" aria-pressed={showPrior} disabled={!priorData || !showCurrent}
          onClick={() => setHidden(showPrior ? "previous" : null)}>● 前期{comparing ? <DeferredLoading>（读取中）</DeferredLoading> : issue ? "（无法比较）" : !priorData && "（无快照）"}</button>}
      </div>
      <div className="board-trend" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart key={linked ? "linked" : "independent"} data={points} accessibilityLayer={false}
            syncId={linked ? "online-snapshots" : undefined} syncMethod="value" margin={{left:0,right:14,top:5,bottom:0}}>
            <CartesianGrid vertical={false} strokeDasharray="3 5" stroke="var(--border)" />
            <XAxis dataKey="time" minTickGap={38} tickFormatter={format} tick={{fontSize:11,fill:"var(--muted-foreground)"}} axisLine={false} tickLine={false} />
            <YAxis allowDecimals={false} width="auto" tickFormatter={n => Number(n).toLocaleString()} tick={{fontSize:11,fill:"var(--muted-foreground)"}} axisLine={false} tickLine={false} />
            <Tooltip filterNull={false} isAnimationActive={false} wrapperStyle={{pointerEvents:"none",zIndex:5}}
              content={({active,label: time}) => {
                const point = active && byTime.get(String(time));
                return point ? <div className="board-trend-tip">{explain(point)}</div> : null;
              }}/>
            {showPrior && <Area type="linear" dataKey="previous" name="前期" dot={{r:2}} stroke="var(--muted-foreground)"
              strokeDasharray="4 4" fill="transparent" isAnimationActive={false}/>}
            {showCurrent && <Area type="linear" dataKey="current" name={"本期" + label} dot={{r:2}} stroke="var(--chart-1)"
              fill="var(--chart-1)" fillOpacity={0.06} strokeWidth={2} isAnimationActive={false}/>}
            {selected && <ReferenceLine x={selected.time} stroke="var(--foreground)" strokeDasharray="3 3"/>}
            <PeriodTargets periods={[...byTime.keys()]} onPick={setPinned}/>
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <label className="flex items-center gap-2">快照明细
        <SelectControl aria-label={label + "快照明细"} value={selected?.time ?? ""} onValueChange={e => setPinned(e)}>
          <option value="">选择时间点</option>
          {points.map(point => <option key={point.time} value={point.time}>{format(point.time)}</option>)}
        </SelectControl>
      </label>
      {selected && <div className="board-trend-tip mt-2" aria-live="polite">{explain(selected)}</div>}
      <p>空白位置表示缺少快照</p>
    </> : <p className="board-no-data">{compare && comparing ? <DeferredLoading>正在读取前期快照…</DeferredLoading> : "所选时段暂无在线快照"}</p>}
  </section>;
}
