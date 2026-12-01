import { object, rows, str, type Row } from "../../infra/api";
// Pure helpers for the crew workload page. All day boundaries follow the server, Asia/Shanghai.
export type Metric = "handled" | "active";
export type SortKey = "name" | "total" | "decided" | "holding" | "duration";
export interface Day { day: string; handled: number; decided: number; active_seconds: number; holding_end: number }
export interface Person {
  admin_id: string; handled: number; decided: number; active_seconds: number; holding: number; exception: number;
  check_issues: number; transferred_in: number; transferred_out: number;
  oldest_holding_since: string | null; duration_median_seconds: number | null; duration_p90_seconds: number | null;
  conclusions: Record<"approved" | "rejected" | "upheld" | "dismissed", number>; daily: Day[];
}
export interface Workload {
  range: { from: string; to: string };
  totals: { handled: number; decided: number; holding: number; exception: number; active_seconds: number;
    duration_median_seconds: number | null; oldest_holding_since: string | null };
  days: { day: string; handled: number; active_seconds: number }[];
  people: Person[];
}
const num = (value: unknown) => Number(value) || 0;
const optional = (value: unknown) => (value == null ? null : Number(value));
export function parseWorkload(page: Row): Workload {
  const totals = object(page.totals), range = object(page.range);
  return {
    range: { from: str(range.from), to: str(range.to) },
    totals: { handled: num(totals.handled), decided: num(totals.decided), holding: num(totals.holding), exception: num(totals.exception),
      active_seconds: num(totals.active_seconds), duration_median_seconds: optional(totals.duration_median_seconds),
      oldest_holding_since: totals.oldest_holding_since ? str(totals.oldest_holding_since) : null },
    days: rows(page.days).map(d => ({ day: str(d.day), handled: num(d.handled), active_seconds: num(d.active_seconds) })),
    people: rows(page.people).map(parsePerson),
  };
}
export function parsePerson(row: Row): Person {
  const c = object(row.conclusions);
  const daily = rows(row.daily).map(d => ({ day: str(d.day), handled: num(d.handled), decided: num(d.decided),
    active_seconds: num(d.active_seconds), holding_end: num(d.holding_end) }));
  return {
    admin_id: str(row.admin_id),
    handled: row.handled == null ? daily.reduce((total, day) => total + day.handled, 0) : num(row.handled),
    decided: row.decided == null ? daily.reduce((total, day) => total + day.decided, 0) : num(row.decided),
    active_seconds: row.active_seconds == null ? daily.reduce((total, day) => total + day.active_seconds, 0) : num(row.active_seconds),
    holding: num(row.holding), exception: num(row.exception), check_issues: num(row.check_issues),
    transferred_in: num(row.transferred_in), transferred_out: num(row.transferred_out),
    oldest_holding_since: row.oldest_holding_since ? str(row.oldest_holding_since) : null,
    duration_median_seconds: optional(row.duration_median_seconds), duration_p90_seconds: optional(row.duration_p90_seconds),
    conclusions: { approved: num(c.approved), rejected: num(c.rejected), upheld: num(c.upheld), dismissed: num(c.dismissed) },
    daily,
  };
}
// ---- dates ----
const dayMs = 86_400_000;
const toDate = (day: string) => new Date(day + "T00:00:00Z");
const toText = (date: Date) => date.toISOString().slice(0, 10);
export const shanghaiToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
export const addDays = (day: string, n: number) => toText(new Date(toDate(day).getTime() + n * dayMs));
export const spanOf = (from: string, to: string) => Math.round((toDate(to).getTime() - toDate(from).getTime()) / dayMs) + 1;
export const spans = [7, 14, 30] as const;
export const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && toText(toDate(value)) === value;
/** Requested range, or the last 7 days. Invalid, reversed, over-long or future ranges fall back so the page never requests them. */
export function resolveRange(from: string | undefined, to: string | undefined, today = shanghaiToday()) {
  if (from && to && isDay(from) && isDay(to) && from <= to && to <= today && spanOf(from, to) <= 31) return { from, to };
  return { from: addDays(today, -6), to: today };
}
/** Move a range one period back or forward without passing today. */
export function shiftRange(from: string, to: string, direction: -1 | 1, today = shanghaiToday()) {
  const span = spanOf(from, to);
  let nextTo = addDays(to, direction * span);
  if (nextTo > today) nextTo = today;
  return { from: addDays(nextTo, -(span - 1)), to: nextTo };
}
export const previousRange = (from: string, to: string) => {
  const span = spanOf(from, to);
  return { from: addDays(from, -span), to: addDays(from, -1) };
};
export const weekday = (day: string) => "日一二三四五六"[toDate(day).getUTCDay()];
export const isWeekend = (day: string) => [0, 6].includes(toDate(day).getUTCDay());
export const dayLabel = (day: string) => Number(day.slice(8));
export const monthDay = (day: string) => Number(day.slice(5, 7)) + "月" + Number(day.slice(8)) + "日";
// ---- formatting ----
export function formatDuration(seconds: number | null) {
  if (seconds == null) return "—";
  if (seconds < 60) return seconds + "秒";
  if (seconds < 3600) { const s = seconds % 60; return Math.floor(seconds / 60) + "分" + (s ? String(s).padStart(2, "0") + "秒" : ""); }
  return (seconds / 3600).toFixed(1) + "小时";
}
export const formatHours = (seconds: number) => (seconds ? (seconds / 3600).toFixed(1) + "h" : "");
export function waitHours(since: string | null, now = Date.now()) {
  return since ? Math.max(0, Math.floor((now - new Date(since).getTime()) / 3_600_000)) : 0;
}
export function formatWait(hours: number) {
  if (hours < 24) return hours + "小时";
  const rest = hours % 24;
  return Math.floor(hours / 24) + "天" + (rest ? rest + "小时" : "");
}
export const stale = (hours: number) => hours > 48;
export function change(current: number, previous: number) {
  if (!previous) return null;
  return Math.round((current - previous) / previous * 100);
}
// ---- matrix ----
export const metricValue = (day: Day, metric: Metric) => metric === "active" ? day.active_seconds : day.handled;
/** 0 for empty, then four shades relative to the busiest person on that day. */
export function heatLevel(value: number, max: number) {
  if (!value || !max) return 0;
  const ratio = value / max;
  return ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.25 ? 2 : 1;
}
export function sortPeople(people: Person[], key: SortKey, direction: 1 | -1, metric: Metric, label: (id: string) => string) {
  const value = (p: Person): string | number => key === "name" ? label(p.admin_id)
    : key === "total" ? (metric === "active" ? p.active_seconds : p.handled)
    : key === "decided" ? p.decided : key === "holding" ? p.holding : (p.duration_median_seconds ?? Infinity);
  return [...people].sort((a, b) => {
    const x = value(a), y = value(b);
    const order = typeof x === "string" ? x.localeCompare(String(y), "zh-CN") : x === y ? 0 : x > (y as number) ? 1 : -1;
    return order * direction || a.admin_id.localeCompare(b.admin_id);
  });
}
export const matchesQuery = (query: string, id: string, label: string) =>
  !query || (id + " " + label).toLowerCase().includes(query.trim().toLowerCase());
export const idle = (p: Person) => !p.handled && !p.holding && !p.active_seconds && !p.transferred_in && !p.transferred_out;
export const workloadPath = "product/work-orders/workload";
export const rangeQuery = (from: string, to: string, source: string) =>
  new URLSearchParams({ from, to, ...(source ? { source } : {}) }).toString();
