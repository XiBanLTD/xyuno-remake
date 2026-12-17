import { ChartPanel } from "../../shared/charts/chart-panel";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { MetricHelp } from "../../shared/metrics/metric-help";
import { useState, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, ZIndexLayer, DefaultZIndexes, usePlotArea, useXAxisScale } from "recharts";
import { str, type Row } from "../../infra/api";
import { chartAxis, chartGrid, chartTooltipStyle, formatCount as count, metricColor } from "../../shared/charts/chart-style";

const shanghaiTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});

function periodLabel(value: string) {
  if (!value || /^\d{4}-\d\d-\d\d$/.test(value)) return value;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? shanghaiTime.format(stamp) : value;
}

export function PeriodTargets({ periods, onPick }: { periods: string[]; onPick: (value: string) => void }) {
  const plot = usePlotArea();
  const scale = useXAxisScale();
  if (!plot || !scale) return null;
  const positions = periods.map(period => scale(period, {position: "middle"}));
  return <ZIndexLayer zIndex={DefaultZIndexes.activeDot + 1}><g aria-hidden="true">{periods.map((period, i) => {
    const x = positions[i];
    if (x == null) return null;
    const before = positions[i - 1], after = positions[i + 1];
    const left = before == null ? plot.x : (before + x) / 2;
    const right = after == null ? plot.x + plot.width : (after + x) / 2;
    return <rect key={period} x={left} y={plot.y} width={right - left} height={plot.height}
      fill="transparent" cursor="pointer" onClick={() => onPick(period)} />;
  })}</g></ZIndexLayer>;
}

function TrendFrame({ panel, title, description, children }: { panel: boolean; title?: string; description?: string; children: ReactNode }) {
  return panel ? <ChartPanel title={title} titleAccessory={description && title ? <MetricHelp label={title} description={description} /> : undefined}>{children}</ChartPanel>
    : <div className={title ? "min-w-0 rounded-xl border bg-card p-4 text-card-foreground sm:p-5" : "min-w-0"}>{children}</div>;
}

export function DashboardTrend({ title, items, fields, periodField, seriesLabels, units, description, bar = false, barFields, detail = true, renderHeader, curveType = "linear", panel = false }: {
  title?: string;
  panel?: boolean;
  curveType?: "linear" | "monotone";
  /** Compose a custom heading around the interactive series legend. */
  renderHeader?: (legend: ReactNode) => ReactNode;
  items: Row[];
  fields: string[];
  periodField: "day" | "captured_at" | "bucket";
  seriesLabels: Record<string,string>;
  units: string | Record<string,string>;
  description?: string;
  bar?: boolean;
  /** Mixed chart: these fields render as bars, the rest as smooth curves. */
  barFields?: string[];
  /** Pick a period on the chart or from the 数据明细 list to read its exact values. */
  detail?: boolean;
}) {
  const [pinned, setPinned] = useState("");
  const [hidden, setHidden] = useState<string[]>([]);

  if (!items.length && !panel) return <TrendFrame {...{panel, title, description}}>{renderHeader?.(null)}{(title || description) && <h3 className="inline-flex items-center text-sm font-semibold">{title}<MetricHelp label={title || "统计口径"} description={description} /></h3>}<p className="grid min-h-32 place-items-center text-sm text-muted-foreground">暂无趋势数据</p></TrendFrame>;
  if (!items.length) return <ChartPanel title={title} titleAccessory={description && title ? <MetricHelp label={title} description={description} /> : undefined} empty actions={<>
    {renderHeader?.(null)}
    {description && !title && <MetricHelp label="统计口径" description={description} />}
  </>} />;

  const periods = items.map(item => str(item[periodField]));
  const selected = pinned ? items.find(item => item[periodField] === pinned) : undefined;
  const unit = (field: string) => typeof units === "string" ? units : units[field];
  const hiddenFields = fields.every(field => hidden.includes(field)) ? [] : hidden;
  const visible = fields.filter(field => !hiddenFields.includes(field));
  const Chart = barFields ? ComposedChart : bar ? BarChart : LineChart;
  const legend = <div className="flex flex-wrap gap-1.5" aria-label="显示的指标">{fields.map((field, i) => {
      const enabled = !hiddenFields.includes(field);
      const name = seriesLabels[field] || field;
      const description = periodField === "bucket" ? `这个时间段内“${name}”记录的调用次数，重复使用分别计数。`
        : field === "dau" ? "每一天有活跃时长的去重账号数，同一账号当天使用多次只计一人。" : undefined;
      return <span key={field} className="inline-flex items-center"><button type="button" aria-pressed={enabled} disabled={enabled && visible.length === 1}
        className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs aria-[pressed=false]:opacity-50"
        onClick={() => setHidden(enabled ? [...hiddenFields, field] : hiddenFields.filter(f => f !== field))}>
        <span aria-hidden="true" className="size-2 rounded-full" style={{background: metricColor(field, i)}} />{seriesLabels[field] || field}
      </button><MetricHelp label={name} description={description} /></span>;
    })}</div>;
  return <TrendFrame {...{panel, title, description}}>
    {renderHeader ? renderHeader(legend) : <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
    {!panel && (title || description) ? <h3 className="inline-flex items-center text-sm font-semibold">{title}<MetricHelp label={title || "统计口径"} description={description} /></h3> : !title && description && <MetricHelp label="统计口径" description={description} />}
    {legend}
    {detail && <label className="ms-auto flex min-w-0 items-center gap-2 text-xs text-muted-foreground"><span className="sr-only">数据明细</span>
      <SelectControl aria-label="选择时间点" value={selected ? pinned : ""} onValueChange={e => setPinned(e)}
        className="w-auto max-w-full text-xs data-[size=default]:h-8">
        <option value="">选择时间点</option>
        {periods.map(period => <option key={period} value={period}>{periodLabel(period)}</option>)}
      </SelectControl>
    </label>}
    </div>}
    <div className="h-60 min-w-0" aria-hidden="true">
      <ResponsiveContainer minWidth={0} initialDimension={{width:400,height:240}}>
        <Chart data={items} accessibilityLayer={false}>
          <CartesianGrid {...chartGrid} />
          <XAxis {...chartAxis} dataKey={periodField} minTickGap={24} tickFormatter={periodLabel} />
          <YAxis {...chartAxis} allowDecimals={false} width="auto" tickFormatter={count} />
          <Tooltip isAnimationActive={false} labelFormatter={label => periodLabel(str(label))}
            wrapperStyle={{pointerEvents:"none", zIndex:2}} contentStyle={chartTooltipStyle}
            itemSorter={entry => fields.indexOf(String(entry.dataKey))}
            formatter={(value, name, entry) => [count(value) + " " + unit(String(entry.dataKey)), name]} />
          {fields.map((field, i) => {
            if (!visible.includes(field)) return null;
            const name = seriesLabels[field] || field;
            if (barFields) return barFields.includes(field)
              ? <Bar key={field} dataKey={field} name={name} fill={metricColor(field, i)} fillOpacity={0.85} radius={[3, 3, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              : <Line key={field} type="monotone" dataKey={field} name={name} stroke={metricColor(field, i)} strokeWidth={2.5}
                  dot={items.length === 1} activeDot={{ r: 4 }} isAnimationActive={false} />;
            return bar
              ? <Bar key={field} dataKey={field} name={name} fill={metricColor(field, i)} isAnimationActive={false} />
              : <Line key={field} type={curveType} dataKey={field} name={name} stroke={metricColor(field, i)} strokeWidth={2}
                  strokeDasharray={i >= 10 ? "2 3" : i >= 5 ? "6 3" : undefined}
                  dot={items.length === 1} isAnimationActive={false} />;
          })}
          {selected && <ReferenceLine x={pinned} stroke="var(--foreground)" strokeDasharray="3 3" />}
          {detail && <PeriodTargets periods={periods} onPick={period => setPinned(current => current === period ? "" : period)} />}
        </Chart>
      </ResponsiveContainer>
    </div>
    {selected && <dl aria-live="polite" className="mt-3 flex flex-wrap gap-x-4 gap-y-2 rounded-md bg-muted px-3 py-2 text-sm">
      {visible.map(field => <div key={field} className="flex gap-1.5">
        <dt className="text-muted-foreground">{seriesLabels[field] || field}</dt>
        <dd className="tabular-nums">{selected[field] == null ? "无记录" : count(selected[field]) + " " + unit(field)}</dd>
      </div>)}
    </dl>}
  </TrendFrame>;
}

export function featureTrendSeries(items: Row[]) {
  const features = [...new Set(items.map(item => str(item.feature)))].sort();
  const buckets = new Map<string, Row>();
  // These are successful GROUP BY counts. An absent feature within a returned bucket had no calls.
  const noCalls = Object.fromEntries(features.map(feature => [feature, 0]));
  for (const item of items) {
    const key = str(item.bucket);
    const bucket = buckets.get(key) ?? {bucket:key, ...noCalls};
    bucket[str(item.feature)] = item.calls;
    buckets.set(key, bucket);
  }
  return { items: [...buckets.values()], fields: features };
}
