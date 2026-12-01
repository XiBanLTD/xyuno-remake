import { expect, test } from "vitest";
import { needsLocalOnlinePreview, withLocalOnlinePreview } from "@/live/domains/analytics/local-online-preview";

test("保留已有真实在线趋势（包括全零读数），缺少采样才允许本地预览", () => {
  expect(needsLocalOnlinePreview({ online_series: [{ logged_in_count: 1 }] })).toBe(false);
  expect(needsLocalOnlinePreview({ online_series: [{ logged_in_count: 0 }] })).toBe(false);
  expect(needsLocalOnlinePreview({ online_series: [] })).toBe(true);
});

test("只替换在线指标及对应前期，其他全局指标保持原值", () => {
  const actual = { kpis: { online: 0, online_peak: 0, dau: 73 }, feature_top: [{ calls: 10 }],
    previous_period: { kpis: { online: 0, online_peak: 0, dau: 51 }, duration_buckets: [{ value: 5 }] } };
  const fixture = { kpis: { online: 124, online_peak: 198, dau: 999 }, online_series: [{ logged_in_count: 124 }],
    previous_period: { kpis: { online: 108, online_peak: 173, dau: 800 }, online_series: [{ logged_in_count: 108 }] } };
  expect(withLocalOnlinePreview(actual, fixture)).toEqual({ ...actual, local_online_preview: true,
    kpis: { online: 124, online_peak: 198, dau: 73 }, online_series: fixture.online_series,
    previous_period: { ...actual.previous_period, kpis: { online: 108, online_peak: 173, dau: 51 },
      online_series: fixture.previous_period.online_series } });
});

test("演示接口无可用采样时保留真实报表", () => {
  const actual = { kpis: { dau: 73 } };
  expect(withLocalOnlinePreview(actual, {})).toBe(actual);
  expect(withLocalOnlinePreview(actual, { online_series: [{ logged_in_count: 0 }] })).toBe(actual);
});
