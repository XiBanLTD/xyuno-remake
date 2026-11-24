import type { RecordValue } from "./client";
export interface AuditSummary {
  from: string;
  to: string;
  as_of: string;
  total: number;
  complete: boolean;
  previous_total: number | null;
  previous_from: string;
  previous_to: string;
  series: {
    date: string;
    count: number;
    previous: number | null;
    states: Record<string, number>;
    previous_states: Record<string, number> | null;
  }[];
  statuses: { status: string; count: number }[];
  previous_statuses: { status: string; count: number }[];
  ranking: { target: string; count: number }[];
}
export interface AuditPageData {
  statuses?: string[];
  items: RecordValue[];
  from: string;
  to: string;
  as_of: string;
  total: number;
  has_more: boolean;
  next_cursor: string | null;
}
export const auditDay = (time: number) =>
  new Date(time + 8 * 3600000).toISOString().slice(0, 10);
export function defaultAuditRange() {
  return {
    from: auditDay(Date.now() - 29 * 86400000),
    to: auditDay(Date.now()),
  };
}
export function auditRangeError(from: string, to: string) {
  const start = Date.parse(from + "T00:00:00+08:00"),
    end = Date.parse(to + "T00:00:00+08:00");
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    auditDay(start) !== from ||
    auditDay(end) !== to ||
    end < start
  )
    return "请选择有效的起止日期。";
  return end - start >= 366 * 86400000 ? "统计区间最多 366 天。" : "";
}
