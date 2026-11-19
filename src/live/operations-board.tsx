import { ListToolbar } from "./list-toolbar";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { MetricSparkline } from "./metric-sparkline";
import { adminRequest, rows, str, type Row } from "./api";
import "./operations-board.css";
import { SnapshotTrend } from "./snapshot-trend";
import { DurationDistribution } from "./duration-distribution";
import { FailureReasons } from "./dashboard-details";
import { useOverviewComparison, type OverviewComparison } from "./overview-comparison";

const periods = [
  ["24h", "24 小时"],
  ["7d", "7 天"],
  ["30d", "30 天"],
  ["90d", "90 天"],
];
const queues = [
  ["reviews", "作品审核", "pending"],
  ["creators", "创作者申请", "pending"],
  ["reports", "内容举报", "open"],
  ["tickets", "客服工单", ""],
  ["participations", "活动申请", "pending"],
  ["withdrawals", "沙箱提现", "pending"],
  ["earnings", "收益结算", "pending"],
];
const dateText = (value: unknown, time = false) =>
  new Date(str(value)).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    ...(time ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
  });
const card = "min-w-0 rounded-xl border bg-card p-4";
const more =
  "text-xs font-medium text-foreground underline-offset-4 hover:underline";

const indicators = [
  ["logged_in_count", "登录在线", "人"],
  ["guest_count", "游客在线", "人"],
  ["active_sessions", "活跃会话", "个"],
  ["running_tasks", "运行中任务", "个"],
];
const shanghaiDate = (time: number) =>
  new Date(time + 8 * 3600000).toISOString().slice(0, 10);
function inputDate(time: number) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 23);
}
const dayMs = 86400000;
export function PeriodSelector({
  range,
  onChange,
}: {
  range: string;
  onChange: (r: string) => void;
}) {
  return (
    <div className="board-periods" aria-label="统计周期">
      {periods.map(([id, title]) => (
        <button
          key={id}
          aria-pressed={id === range}
          onClick={() => onChange(id)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}
function dayPeaks(samples: Row[], field: string) {
  const peaks = new Map<string, number>();
  for (const sample of samples) {
    const day = shanghaiDate(Date.parse(str(sample.captured_at)));
    peaks.set(day, Math.max(peaks.get(day) ?? 0, Number(sample[field])));
  }
  return peaks;
}
function DailyDistribution({ start, end, peaks, title, filters }: {
  start: number;
  end: number;
  peaks: Map<string, number>;
  title: string;
  filters: Record<string, string>;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState("");
  const firstDay = Date.parse(shanghaiDate(start) + "T00:00:00+08:00");
  const offset = new Date(firstDay + 8 * 3600000).getUTCDay();
  const days = Math.floor((end - firstDay) / dayMs) + 1;
  const maxPeak = Math.max(1, ...peaks.values());
  const months: { column: number; label: string }[] = [];
  const cells = Array.from({ length: days }, (_, i) => {
    const time = firstDay + i * dayMs;
    const day = shanghaiDate(time);
    const week = Math.floor((offset + i) / 7) + 1;
    if (!i || day.endsWith("-01")) {
      if (months.length && week - months[months.length - 1].column < 2) months.pop();
      months.push({ column: week, label: Number(day.slice(5, 7)) + "月" });
    }
    const peak = peaks.get(day);
    const level = peak == null ? -1 : peak === 0 ? 0 : Math.ceil(peak / maxPeak * 4);
    const label = day + " · " + (peak == null ? "无快照" : title + "峰值 " + peak);
    const lower = Math.max(time, start);
    const upper = Math.min(time + dayMs - 1, end);
    if (lower === upper) {
      // A window ending at midnight can contain just that instant in its final day.
      return <span key={day} data-level={level} tabIndex={0} aria-label={label} title={label}
        onFocus={() => setDetail(label)} onBlur={() => setDetail("")}
        onMouseEnter={() => setDetail(label)} onMouseLeave={() => setDetail("")} />;
    }
    return <Link key={day} data-level={level} title={label} aria-label={label}
      onFocus={() => setDetail(label)} onBlur={() => setDetail("")}
      onMouseEnter={() => setDetail(label)} onMouseLeave={() => setDetail("")}
      to="/$module" params={{ module: "dashboard" }}
      search={{ ...filters, view: "overview", range: "custom",
        from: inputDate(lower), to: inputDate(upper) }}
    />;
  });
  useEffect(() => {
    if (scroll.current) scroll.current.scrollLeft = scroll.current.scrollWidth;
    setDetail("");
  }, [start, end, title]);
  return <>
    <p>按周与星期查看每日快照峰值</p>
    <div className="board-calendar-layout">
      <div className="board-weekdays" aria-hidden>{["日","一","二","三","四","五","六"].map(d => <span key={d}>{d}</span>)}</div>
      <div className="board-calendar-scroll" ref={scroll}>
        <div className="board-months" aria-hidden>{months.map(m => <span key={m.column} style={{ gridColumn: m.column }}>{m.label}</span>)}</div>
        <div className="board-calendar">
          {Array.from({ length: offset }, (_, i) => <span key={i} />)}
          {cells}
        </div>
      </div>
    </div>
    <footer><small>{shanghaiDate(start)} — {shanghaiDate(end)}</small>
      <small className="board-heat-key">低 {[0,1,2,3,4].map(level => <i key={level} data-level={level} />)} 高 <i data-level={-1} /> 无快照</small>
    </footer>
    <p className="board-calendar-detail">{detail || (peaks.size ? "悬停或聚焦查看峰值，选择日期查看当日快照。" : "所选时段暂无快照，在线峰值未知。")}</p>
  </>;
}
export function BoardCharts({
  data,
  range,
  filters = {},
  comparison,
}: {
  data: Row;
  range: string;
  filters?: Record<string, string>;
  comparison: OverviewComparison;
}) {
  const [selected, setSelected] = useState([indicators.find(([key]) => key === filters.metric)?.[0] ?? indicators[0][0]]);
  const [linked, setLinked] = useState(false);
  const [ascending, setAscending] = useState(false);
  const field = selected[selected.length - 1];
  const [compare, setCompare] = useState(true);
  const { start, end, loading: comparing, error: issue } = comparison;
  const samples = rows(data.online_series);
  const prior = rows(comparison.data?.online_series);
  const span = end - start;
  const priorOffset = span + 1;
  const title = indicators.find((i) => i[0] === field)![1];
  const peaks = dayPeaks(samples, field);
  const hourly = span <= dayMs;
  const bucketMs = hourly ? 3600000 : dayMs;
  const bucket = (time: number) => Math.floor((time + 8 * 3600000) / bucketMs);
  const values = (list: Row[], offset: number, metric: string) => {
    const map = new Map<number, number>();
    for (const r of list) {
      const k = bucket(Date.parse(str(r.captured_at)) + offset);
      map.set(k, Math.max(map.get(k) ?? 0, Number(r[metric])));
    }
    return map;
  };
  function trend(metric: string) {
    const current = values(samples, 0, metric),
      previous = values(prior, priorOffset, metric);
    return Array.from(
      { length: Math.max(0, bucket(end) - bucket(start) + 1) },
      (_, i) => {
        const k = bucket(start) + i;
        return {
          time: new Date(k * bucketMs - 8 * 3600000).toISOString(),
          current: current.get(k),
          previous: previous.get(k),
        };
      },
    );
  }
  const top = rows(data.feature_top).sort(
      (a, b) => (Number(a.calls) - Number(b.calls)) * (ascending ? 1 : -1),
    ),
    totalCalls = top.reduce((s, r) => s + Number(r.calls), 0);
  return (
    <div className="xb-board">
      <section className="board-strip" aria-label="在线快照指标">
        {indicators.map(([key, label, unit]) => {
          const last = samples.at(-1),
            lastPrior = prior.at(-1);
          const delta =
            last && lastPrior
              ? Number(last[key]) - Number(lastPrior[key])
              : null;
          return (
            <button
              key={key}
              aria-label={"查看" + label + "趋势"}
              aria-describedby={"snapshot-" + key}
              aria-pressed={selected.includes(key)}
              aria-disabled={selected.length === 1 && selected[0] === key}
              onClick={() =>
                setSelected((current) =>
                  current.includes(key)
                    ? current.length === 1
                      ? current
                      : current.filter((value) => value !== key)
                    : [...current, key],
                )
              }
            >
              <span>{label}</span>
              <strong>
                {last ? Number(last[key]).toLocaleString() : "—"}{" "}
                <small>{unit}</small>
              </strong>
              <div id={"snapshot-" + key} className="grid gap-0.5">
              <small>{last ? "最近快照 · " + dateText(last.captured_at, true) : "本期暂无快照"}</small>
              {compare && <small>
                {comparing ? "正在读取前期…" : issue ? "前期读取失败"
                  : !lastPrior ? "前期暂无快照"
                  : <>前期 {Number(lastPrior[key]).toLocaleString()} {unit} · {dateText(lastPrior.captured_at, true)}
                    {delta !== null && <><br />环比 {delta === 0 ? "持平"
                      : Number(lastPrior[key]) === 0 ? "新增 " + delta + " " + unit
                      : (delta > 0 ? "+" : "") + (100 * delta / Number(lastPrior[key])).toLocaleString("zh-CN", {maximumFractionDigits: 1}) + "%"}
                    </>}</>}
              </small>}
              </div>
              <MetricSparkline label={label} series={{kind:"snapshots", rows:samples, field:key}} />
            </button>
          );
        })}
      </section>
      <div className="board-toolbar board-comparison">
        <span>选择指标卡查看趋势</span>
        <div className="flex flex-wrap gap-4">
          <label>
            <input
              type="checkbox"
              checked={compare}
              onChange={(e) => setCompare(e.target.checked)}
            />{" "}
            对比前一周期
          </label>
          <label>
            <input
              type="checkbox"
              checked={selected.length > 1 && linked}
              disabled={selected.length === 1}
              onChange={(e) => setLinked(e.target.checked)}
            />{" "}
            联动悬停
          </label>
        </div>
      </div>
      {compare && issue && <p role="alert">{issue}</p>}
      <div
        className={
          selected.length > 1 ? "board-row board-multiple" : "board-row"
        }
      >
        <div className="board-trends">
          {selected.map(metric => {
            const [, label, unit] = indicators.find(([key]) => key === metric)!;
            return <SnapshotTrend key={metric} points={trend(metric)} {...{ label, unit, hourly, linked,
              compare, comparing, issue, start, end, bucketMs }} />;
          })}
        </div>
        <section className="board-panel">
          <header>
            <h2>功能调用排行</h2>
            <Link
              className={more}
              to="/$module"
              params={{ module: "dashboard" }}
              search={{ ...filters, view: "features", range }}
            >
              功能明细
            </Link>
          </header>
          <div className="board-rank-tools">
            <p>调用次数 · TOP 5</p>
            <select
              aria-label="功能排行排序"
              value={ascending ? "asc" : "desc"}
              onChange={(e) => setAscending(e.target.value === "asc")}
            >
              <option value="desc">降序</option>
              <option value="asc">升序</option>
            </select>
          </div>
          <ol className="board-rank">
            {top.map((r, i) => (
              <li key={str(r.feature)}>
                <Link to="/$module" params={{ module: "dashboard" }}
                  search={{ ...filters, view: "features", range, feature: str(r.feature) }}>
                <div>
                  <span>
                    {String(i + 1).padStart(2, "0")}　
                    {str(r.label || r.feature)}
                  </span>
                  <strong>{Number(r.calls).toLocaleString()} 次</strong>
                </div>
                <small>
                  占榜内调用{" "}
                  {totalCalls
                    ? ((Number(r.calls) / totalCalls) * 100).toFixed(1)
                    : 0}
                  %
                </small>
                <div className="board-track">
                  <i
                    style={{
                      width:
                        (Number(r.calls) / Math.max(1, totalCalls)) * 100 + "%",
                    }}
                  />
                </div>
                </Link>
              </li>
            ))}
          </ol>
          {!top.length && <p className="board-no-data">所选时段暂无调用</p>}
        </section>
      </div>
      <div className="board-row board-bottom">
        <section className="board-panel">
          <header>
            <h2>每日{title}分布</h2>
            <small>{peaks.size} 天有记录</small>
          </header>
          <DailyDistribution {...{start, end, peaks, title}} filters={{ ...filters, metric: field }} />
        </section>
        <section className="board-panel">
          <header>
            <h2>用户在线时长分布</h2>
            <Link
              className={more}
              to="/$module"
              params={{ module: "dashboard" }}
              search={{ ...filters, view: "users", range }}
            >
              用户分析
            </Link>
          </header>
          <DurationDistribution groups={rows(data.duration_buckets)} />
        </section>
      </div>
    </div>
  );
}
export function Workbench({
  data,
  token,
  version,
  refresh,
  loading,
}: {
  data: Row;
  token: string;
  version: number;
  refresh: () => void;
  loading: boolean;
}) {
  const [range, setRange] = useState("30d");
  const [board, setBoard] = useState<Row>({});
  const comparison = useOverviewComparison(token, board, range);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    setBoard({});
    adminRequest(token, "product/dashboard?view=overview&range=" + range).then(
      (result) => {
        if (active) setBoard(result);
      },
      (e) => {
        if (active) setError(e.message);
      },
    );
    return () => {
      active = false;
    };
  }, [token, range, version]);
  return (
    <div className="grid gap-3">
      <ListToolbar refresh={refresh} loading={loading}>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold">运营概览</h2>
          <PeriodSelector range={range} onChange={setRange} />
        </div>
      </ListToolbar>
      {error ? (
        <p role="alert">{error}</p>
      ) : board.kpis ? (
        <BoardCharts data={board} range={range} comparison={comparison} />
      ) : (
        <p role="status">正在读取运营指标…</p>
      )}
      <section className={card}>
        <h2 className="mb-3 font-semibold">待办队列</h2>
        <div className="flex flex-wrap gap-1.5">
          {queues.map(([module, title, status]) => (
            <Link
              key={module}
              className="flex min-w-32 flex-[1_1_8rem] items-center justify-between gap-2 rounded-md border bg-muted/35 px-3 py-2 text-sm hover:bg-muted"
              to="/$module"
              params={{ module }}
              search={status ? { status } : {}}
            >
              <span>{title}</span>
              <strong className="tabular-nums">
                {str(data[module]) || "—"} ›
              </strong>
            </Link>
          ))}
        </div>
      </section>
      {rows(board.alerts).length > 0 && (
        <section className={card}>
          <h2 className="mb-2 font-semibold">功能调用异常</h2>
          <FailureReasons items={rows(board.alerts)} />
        </section>
      )}
    </div>
  );
}
