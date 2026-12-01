import { type CSSProperties } from 'react'
import { DeferredLoading } from '@xinyuzhou/admin-ui'
import { type Row } from '../../infra/api'
import { MetricHelp } from '../../shared/metrics/metric-help'
import { metricColor } from '../../shared/charts/chart-style'
import './snapshot-reading.css'

const shanghaiOffset = 8 * 3600000
export type ReadingPoint = { time: number; value?: number }

// Keep the detail chart's Shanghai hour/day boundaries, retaining each bucket's
// actual final snapshot rather than its peak so the last point matches the reading.
export function snapshotReadingPoints(samples: Row[], metric: string, start: number, end: number, bucketMs: number): ReadingPoint[] {
  const bucket = (time: number) => Math.floor((time + shanghaiOffset) / bucketMs)
  const latest = new Map<number, ReadingPoint>()
  for (const sample of samples) {
    const time = Date.parse(String(sample.captured_at))
    if (time < start || time > end || sample[metric] == null) continue
    const key = bucket(time)
    if (!latest.has(key) || time > latest.get(key)!.time) latest.set(key, {time, value: Number(sample[metric])})
  }
  return Array.from({length: Math.max(0, bucket(end) - bucket(start) + 1)}, (_, index) => {
    const key = bucket(start) + index
    return latest.get(key) ?? {time: key * bucketMs - shanghaiOffset}
  })
}

function ReadingTrend({ points, start, end, hourly, label, unit }: {
  points: ReadingPoint[]; start: number; end: number; hourly: boolean; label: string; unit: string
}) {
  const recorded = points.filter((point): point is ReadingPoint & {value: number} => point.value != null)
  if (!recorded.length) return <span className="snapshot-reading-empty">暂无快照趋势</span>
  const min = Math.min(...recorded.map(point => point.value)), max = Math.max(...recorded.map(point => point.value))
  const x = (time: number) => 7 + (time - start) / Math.max(1, end - start) * 206
  const y = (value: number) => min === max ? 44 : 68 - (value - min) / (max - min) * 48
  const segments: (ReadingPoint & {value: number})[][] = []
  let segment: (ReadingPoint & {value: number})[] | undefined
  for (const point of points) {
    if (point.value == null) { segment = undefined; continue }
    if (!segment) { segment = []; segments.push(segment) }
    segment.push(point as ReadingPoint & {value: number})
  }
  const latest = recorded.at(-1)!
  const date = (time: number) => new Date(time).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', ...(hourly ? {hour: '2-digit', minute: '2-digit', hour12: false} : {})})
  const shortDate = (time: number) => hourly ? new Date(time).toLocaleTimeString('zh-CN', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false}) : date(time)
  return <span className="snapshot-reading-trend" role="img"
    aria-label={`${label}，按${hourly ? '小时' : '日'}末次快照；${date(start)}至${date(end)}，最低 ${min} ${unit}，最高 ${max} ${unit}，末次 ${latest.value} ${unit}；缺样断线`}>
    <span className="snapshot-reading-range">{min === max ? `样本 ${min.toLocaleString()}` : `${min.toLocaleString()} — ${max.toLocaleString()}`}<span>{hourly ? '小时' : '每日'}末次</span></span>
    <svg viewBox="0 0 220 84" preserveAspectRatio="none" aria-hidden="true">
      <line x1="7" x2="213" y1="68" y2="68" className="snapshot-reading-baseline" />
      {segments.map((items, index) => <g key={index}>
        {items.length > 1 && <><path className="snapshot-reading-area" d={`M ${x(items[0].time)} 73 ${items.map(point => `L ${x(point.time)} ${y(point.value)}`).join(' ')} L ${x(items.at(-1)!.time)} 73 Z`} />
          <path className="snapshot-reading-line" d={items.map((point, i) => `${i ? 'L' : 'M'} ${x(point.time)} ${y(point.value)}`).join(' ')} /></>}
        {items.length === 1 && <circle cx={x(items[0].time)} cy={y(items[0].value)} r="2.5" data-reading-isolated={items[0].value} />}
      </g>)}
      <circle cx={x(latest.time)} cy={y(latest.value)} r="4" className="snapshot-reading-latest" data-reading-latest={latest.value} />
    </svg>
    <span className="snapshot-reading-dates"><span>{shortDate(start)}</span><span>{shortDate(end)}</span></span>
  </span>
}

export function SnapshotReading({ metric, label, unit, index, samples, last, lastPrior, selected, compare, comparing, issue, start, end, bucketMs, onSelect }: {
  metric: string; label: string; unit: string; index: number; samples: Row[]; last?: Row; lastPrior?: Row;
  selected: boolean; compare: boolean; comparing: boolean; issue: string; start: number; end: number; bucketMs: number; onSelect: () => void
}) {
  const delta = last && lastPrior ? Number(last[metric]) - Number(lastPrior[metric]) : null
  const change = delta === null ? '' : delta === 0 ? '持平' : Number(lastPrior![metric]) === 0 ? `新增 ${delta} ${unit}`
    : (delta > 0 ? '+' : '') + (100 * delta / Number(lastPrior![metric])).toLocaleString('zh-CN', {maximumFractionDigits: 1}) + '%'
  return <div className="board-snapshot-card snapshot-reading" data-active={selected} style={{'--snapshot-color': metricColor(metric, index)} as CSSProperties}>
    <button type="button" className="board-snapshot-select snapshot-reading-select"
      aria-label={`查看${label}趋势，最近快照 ${last ? Number(last[metric]).toLocaleString() + ' ' + unit : '未知'}`}
      aria-pressed={selected} aria-controls="snapshot-trends" onClick={onSelect}>
      <span className="snapshot-reading-copy">
        <span className="snapshot-reading-label">{label}</span>
        <strong>{last ? Number(last[metric]).toLocaleString() : '—'}<small>{unit}</small></strong>
        {compare && <span className="snapshot-reading-comparison">
          {comparing ? <DeferredLoading>正在读取前期…</DeferredLoading> : issue ? '前期读取失败' : !lastPrior ? '前期暂无快照'
            : <><span className="snapshot-reading-change" data-direction={delta == null || delta === 0 ? 'flat' : delta > 0 ? 'up' : 'down'}>环比 {change}</span><small>前期 {Number(lastPrior[metric]).toLocaleString()} {unit}</small></>}
        </span>}
      </span>
      <ReadingTrend points={snapshotReadingPoints(samples, metric, start, end, bucketMs)} {...{start, end, label, unit}} hourly={bucketMs === 3600000} />
    </button>
    <MetricHelp label={label} />
  </div>
}
