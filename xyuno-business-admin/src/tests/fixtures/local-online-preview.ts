import { object, rows, type Row } from "../../live/infra/api";

export const localOnlinePreviewTenant = "local-analytics-fixture";

/** Only the two online metrics use fixtures; all other platform totals retain their scope. */
export function withLocalOnlinePreview(actual: Row, fixture: Row): Row {
  const samples = rows(fixture.online_series);
  if (!samples.length || !samples.some(sample => Number(sample.logged_in_count) > 0)) return actual;
  const previous = object(actual.previous_period), fixturePrevious = object(fixture.previous_period);
  const onlineKpis = (data: Row, demo: Row) => ({ ...object(data.kpis),
    online: object(demo.kpis).online, online_peak: object(demo.kpis).online_peak });
  return { ...actual, local_online_preview: true, online_series: fixture.online_series,
    kpis: onlineKpis(actual, fixture),
    ...(actual.previous_period ? { previous_period: { ...previous,
      kpis: onlineKpis(previous, fixturePrevious), online_series: fixturePrevious.online_series } } : {}),
  };
}

export function needsLocalOnlinePreview(data: Row) {
  return rows(data.online_series).length === 0;
}
