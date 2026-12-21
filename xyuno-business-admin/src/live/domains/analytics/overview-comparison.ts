import { useEffect, useState } from "react";
import { adminRequest, apiPath, object, str, type Row } from "../../infra/api";

const day = 86_400_000;
const spans: Record<string, number> = { "24h": day, "3d": 3 * day, "7d": 7 * day, "15d": 15 * day, "30d": 30 * day, "90d": 90 * day };

export type OverviewComparison = {
  start: number;
  end: number;
  data: Row | null;
  error: string;
  loading: boolean;
};

export function comparisonWindow(data: Row, range: string, filters: Record<string, string>) {
  const period = object(data.period);
  const custom = range === "custom";
  const end = Date.parse(str(period.to ?? (custom ? filters.to : data.refreshed_at)));
  const start = period.from || custom ? Date.parse(str(period.from ?? filters.from)) : end - spans[range];
  let request = "";
  if (data.kpis && (period.to && period.from || custom) && end > start) {
    const params = new URLSearchParams({
      view: "overview",
      range: "custom",
      from: new Date(start - (end - start) - 1).toISOString(),
      to: new Date(start - 1).toISOString(),
    });
    for (const key of ["tenant_id", "kind", "moderation_status", "tag", "author", "push_q"]) {
      if (filters[key]) params.set(key, filters[key]);
    }
    request = apiPath("product/dashboard", params);
  }
  return { start, end, request };
}

export function useOverviewComparison(token: string, data: Row, range: string, filters: Record<string, string> = {}): OverviewComparison {
  const window = comparisonWindow(data, range, filters);
  const {start, end} = window;
  const embedded = data.previous_period ? object(data.previous_period) : null;
  const request = embedded ? "" : window.request;
  const [result, setResult] = useState<{token: string; request: string; snapshot: Row; data: Row | null; error: string}>();
  useEffect(() => {
    if (!request) return;
    let active = true;
    adminRequest(token, request).then(
      previous => { if (active) setResult({token, request, snapshot: data, data: previous, error: ""}); },
      (error: Error) => { if (active) setResult({token, request, snapshot: data, data: null, error: error.message}); },
    );
    return () => { active = false; };
  }, [request, token, data]);
  const current = result?.token === token && result.request === request && result.snapshot === data ? result : undefined;
  return {
    start, end,
    data: embedded ?? current?.data ?? null,
    error: current?.error ?? (data.kpis && !embedded && !request ? "缺少统计区间，无法比较前期。" : ""),
    loading: Boolean(request && !current),
  };
}
