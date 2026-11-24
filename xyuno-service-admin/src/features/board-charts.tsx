import { SelectControl } from '@xinyuzhou/admin-ui'
import { Checkbox } from '@/components/ui/checkbox'
import { cardScroll } from "@/components/ui/table";
import { useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Link, useNavigate } from "@tanstack/react-router";
import type { RecordValue } from "@/api/client";
import type { AuditSummary } from "@/api/audit";
import { statusColor } from "@/components/shared/status-badge";
import { statuses } from "@/app/modules";
import "./board.css";

const tooltipStyle = {
  background: "var(--popover)",
  color: "var(--popover-foreground)",
  borderColor: "var(--border)",
  borderRadius: 8,
  fontSize: 12,
};
const metrics = [
  ["total", "管理操作"],
  ["completed", "已完成"],
  ["failed", "失败"],
  ["uncertain", "待核实"],
];
export function BoardCharts({
  summary,
  apps,
  devices,
  compare,
  error,
  loading,
}: {
  summary?: AuditSummary;
  apps?: RecordValue[];
  devices?: RecordValue[];
  compare: boolean;
  error?: string;
  loading: boolean;
}) {
  const [selected, setSelected] = useState(["total"]),
    [ascending, setAscending] = useState(false),
    [linked, setLinked] = useState(true);
  const navigate = useNavigate();
  if (!summary)
    return (
      <section className="board-panel">
        <p role={error ? "alert" : "status"}>
          {error ||
            (loading ? "正在统计所选日期的完整审计数据…" : "登录后查看统计")}
        </p>
      </section>
    );
  const search = { from: summary.from, to: summary.to, as_of: summary.as_of };
  const ranking = [...summary.ranking].sort(
    (a, b) =>
      (ascending ? a.count - b.count : b.count - a.count) ||
      a.target.localeCompare(b.target),
  );
  const names = new Map(
    [...(apps ?? []), ...(devices ?? [])].map((item) => [
      String(item.id),
      String(item.name || item.id),
    ]),
  );
  const amount = (key: string, previous = false) =>
    key === "total"
      ? previous
        ? summary.previous_total
        : summary.total
      : ((previous ? summary.previous_statuses : summary.statuses).find(
          (item) => item.status === key,
        )?.count ?? 0);
  const series = (key: string) =>
    summary.series.map((row) => ({
      date: row.date,
      day: row.date.slice(5),
      count: key === "total" ? row.count : (row.states[key] ?? 0),
      previous: !compare
        ? null
        : key === "total"
          ? row.previous
          : (row.previous_states?.[key] ?? 0),
    }));
  const peak = Math.max(1, ...summary.series.map((row) => row.count));
  const padding = (new Date(summary.from + "T12:00:00Z").getUTCDay() + 6) % 7;
  const segments = summary.statuses.map((row) => ({
    name: statuses[row.status] || row.status,
    value: row.count,
    status: row.status,
  }));
  const statusSearch = (key: string) => ({
    ...search,
    ...(key === "total" ? {} : { status: key }),
  });
  const percentage = (count: number) =>
    summary.total ? ((100 * count) / summary.total).toFixed(1) + "%" : "0.0%";
  return (
    <>
      <section className="board-kpis" aria-label="日期范围审计指标">
        {metrics.map(([key, title]) => {
          const value = amount(key) ?? 0,
            previous = amount(key, true),
            delta = previous === null ? null : value - previous;
          return (
            <button
              className="board-kpi audit-kpi"
              key={key}
              aria-label={"查看" + title + "趋势"}
              aria-pressed={selected.includes(key)}
              onClick={() =>
                setSelected((current) =>
                  current.includes(key)
                    ? current.length === 1
                      ? current
                      : current.filter((id) => id !== key)
                    : [...current, key],
                )
              }
            >
              <span>{title}</span>
              <strong>{value.toLocaleString()}</strong>
              <p>
                {compare && previous !== null ? (
                  <>
                    <span
                      className={
                        delta! > 0
                          ? "board-delta-up"
                          : delta! < 0
                            ? "board-delta-down"
                            : ""
                      }
                    >
                      {delta! > 0 ? "+" : ""}
                      {delta} 条
                    </span>
                    　前期 {previous.toLocaleString()}
                  </>
                ) : (
                  "所选日期内完整记录"
                )}
              </p>
              <div className="board-spark" aria-hidden>
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <AreaChart data={series(key)}>
                    <Area
                      dataKey="count"
                      stroke={key === "total" ? "var(--primary)" : statusColor(key)}
                      fill={key === "total" ? "var(--primary)" : statusColor(key)}
                      fillOpacity={0.08}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </button>
          );
        })}
      </section>
      <div className="board-chart-controls">
        <span>
          {summary.from} — {summary.to} · 共 {summary.total.toLocaleString()} 条
        </span>
        <label>
          <Checkbox

            checked={linked}
            onCheckedChange={(e) => setLinked((e === true))}
          />{" "}
          联动悬停
        </label>
      </div>
      <div
        className={selected.length === 1 ? "board-primary" : "board-multitrend"}
      >
        <div className="board-trends">
          {selected.map((key) => (
            <section className="board-panel" key={key}>
              <header>
                <div>
                  <h2>
                    {key === "total"
                      ? "每日管理操作趋势"
                      : metrics.find((item) => item[0] === key)![1] +
                        "操作趋势"}
                  </h2>
                  <p>按发生日期统计 · 北京时间 · 点击图中日期查看明细</p>
                </div>
                <Link
                  to="/$module"
                  params={{ module: "audit" }}
                  search={statusSearch(key)}
                >
                  查看明细 ↗
                </Link>
              </header>
              <div className="board-legend">
                <span style={{ color: key === "total" ? "var(--primary)" : statusColor(key) }}>● 本期</span>
                {compare && (
                  <span style={{ color: "var(--muted-foreground)" }}>
                    ● 前期 {summary.previous_from} — {summary.previous_to}
                  </span>
                )}
              </div>
              <div className="board-trend">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <AreaChart
                    data={series(key)}
                    syncId={linked ? "audit-period" : undefined}
                    syncMethod="value"
                    margin={{ left: -20, right: 14, top: 8, bottom: 4 }}
                    onClick={(state) => {
                      const date = state.activeLabel;
                      if (
                        typeof date === "string" &&
                        summary.series.some((row) => row.date === date)
                      )
                        void navigate({
                          to: "/$module",
                          params: { module: "audit" },
                          search: {
                            ...statusSearch(key),
                            from: date,
                            to: date,
                          },
                        });
                    }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 4"
                      vertical={false}
                      stroke="var(--border)"
                    />
                    <XAxis
                      dataKey="date"
                      tickFormatter={(v) => String(v).slice(5)}
                      minTickGap={28}
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                    />
                    <YAxis
                      allowDecimals={false}
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                    />
                    <Tooltip
                      labelFormatter={(label) => {
                        if (!compare) return String(label);
                        const index = summary.series.findIndex((row) => row.date === label);
                        const previous = new Date(summary.previous_from + "T00:00:00Z");
                        previous.setUTCDate(previous.getUTCDate() + index);
                        return `${label}（前期 ${previous.toISOString().slice(0, 10)}）`;
                      }}
                      contentStyle={tooltipStyle}
                    />
                    {compare && (
                      <Area
                        dataKey="previous"
                        name="前期操作数"
                        stroke="var(--muted-foreground)"
                        strokeDasharray="5 3"
                        fill="transparent"
                        dot={summary.series.length <= 31 ? { r: 2 } : false}
                        isAnimationActive={false}
                      />
                    )}
                    <Area
                      dataKey="count"
                      name="本期操作数"
                      stroke={key === "total" ? "var(--primary)" : statusColor(key)}
                      strokeWidth={2}
                      fill={key === "total" ? "var(--primary)" : statusColor(key)}
                      fillOpacity={0.07}
                      dot={summary.series.length <= 31 ? { r: 3, fill: "var(--card)" } : false}
                      activeDot={{ r: 4 }}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>
          ))}
        </div>
        <section className="board-panel">
          <header>
            <div>
              <h2>管理对象操作排行</h2>
              <p>所选日期 · 全部 {ranking.length} 个对象</p>
            </div>
            <SelectControl
              aria-label="操作排行排序"
              value={ascending ? "asc" : "desc"}
              onValueChange={(e) => setAscending(e === "asc")}
            >
              <option value="desc">降序</option>
              <option value="asc">升序</option>
            </SelectControl>
          </header>
          <div className={cardScroll + " board-ranking-list"}>
            {ranking.map((row, i) => (
              <Link
                className="board-rank"
                key={row.target}
                to="/$module"
                params={{ module: "audit" }}
                search={{ ...search, target: row.target }}
              >
                <div>
                  <span>
                    <small>{String(i + 1).padStart(2, "0")}</small>
                    {names.get(row.target) || row.target || "未指定对象"}
                  </span>
                  <strong>{row.count.toLocaleString()} 次</strong>
                </div>
                <small>占本期操作 {percentage(row.count)}</small>
                <div className="board-track">
                  <i style={{ width: percentage(row.count) }} />
                </div>
              </Link>
            ))}
          </div>
          {!ranking.length && (
            <p className="board-empty">所选日期没有操作记录</p>
          )}
        </section>
      </div>
      <div className="board-secondary">
        <section className="board-panel">
          <header>
            <div>
              <h2>每日操作分布</h2>
              <p>点击日期下钻 · 0 表示该日没有审计记录</p>
            </div>
            <small>
              {summary.series.filter((row) => row.count > 0).length} 天有操作
            </small>
          </header>
          <div className="board-calendar">
            <div>
              {["一", "二", "三", "四", "五", "六", "日"].map((label) => (
                <small key={label}>{label}</small>
              ))}
            </div>
            <div
              className="board-heat"
              style={{
                gridTemplateColumns:
                  "repeat(" +
                  Math.ceil((summary.series.length + padding) / 7) +
                  ",1fr)",
              }}
            >
              {Array.from({ length: padding }, (_, i) => (
                <i key={"pad" + i} />
              ))}
              {summary.series.map((row) => (
                <Link
                  key={row.date}
                  aria-label={row.date + " " + row.count + " 条记录"}
                  title={row.date + " · " + row.count + " 条记录"}
                  to="/$module"
                  params={{ module: "audit" }}
                  search={{ ...search, from: row.date, to: row.date }}
                  style={{
                    background: row.count
                      ? "color-mix(in srgb, var(--primary) " +
                        (25 + (75 * row.count) / peak) +
                        "%, var(--card))"
                      : "var(--muted)",
                  }}
                />
              ))}
            </div>
          </div>
          <footer>
            {summary.from} — {summary.to}
            <span className="float-right">颜色由淡到浓，操作数由少到多</span>
          </footer>
        </section>
        <section className="board-panel">
          <header>
            <div>
              <h2>操作结果分布</h2>
              <p>所选日期 · 点击结果查看对应记录</p>
            </div>
          </header>
          <div className="board-donut">
            <div>
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <PieChart>
                  <Pie
                    data={
                      segments.length
                        ? segments
                        : [{ name: "暂无数据", value: 1, status: "" }]
                    }
                    dataKey="value"
                    innerRadius="63%"
                    outerRadius="88%"
                    startAngle={90}
                    endAngle={-270}
                    isAnimationActive={false}
                    onClick={(_row, index) => {
                      if (summary.total)
                        void navigate({
                          to: "/$module",
                          params: { module: "audit" },
                          search: { ...search, status: segments[index].status },
                        });
                    }}
                  >
                    {(segments.length ? segments : [{ status: "empty" }]).map(
                      (row) => (
                        <Cell
                          key={row.status}
                          fill={
                            segments.length
                              ? statusColor(row.status)
                              : "var(--muted)"
                          }
                          stroke="var(--card)"
                        />
                      ),
                    )}
                  </Pie>
                  {segments.length > 0 && (
                    <Tooltip contentStyle={tooltipStyle} itemStyle={{ color: "var(--foreground)" }} formatter={(value) => String(value) + " 次"} />
                  )}
                </PieChart>
              </ResponsiveContainer>
              <b>
                {summary.total.toLocaleString()}
                <small>管理操作</small>
              </b>
            </div>
            <ul className={cardScroll}>
              {segments.map((row) => (
                <li key={row.status}>
                  <Link
                    to="/$module"
                    params={{ module: "audit" }}
                    search={{ ...search, status: row.status }}
                  >
                    <i style={{ background: statusColor(row.status) }} />
                    {row.name}
                    <strong>
                      {row.value} · {percentage(row.value)}
                    </strong>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </>
  );
}
