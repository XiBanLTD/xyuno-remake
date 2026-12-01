// Shared recharts styling so every business chart uses the same grid, axes, tooltip and palette.

export const chartTick = { fontSize: 11, fill: "var(--muted-foreground)" };

export const chartAxis = { tick: chartTick, axisLine: false, tickLine: false } as const;

export const chartGrid = { vertical: false, strokeDasharray: "3 5", stroke: "var(--border)" } as const;

export const chartTooltipStyle = {
  background: "var(--popover)", color: "var(--popover-foreground)", borderColor: "var(--border)", fontSize: 12,
};

export const formatCount = (value: unknown) => Number(value).toLocaleString();

// Fixed hues follow the theme's chart lightness in both light and dark appearances.
const hues = [160, 250, 75, 305, 350, 210, 35, 275, 110, 185, 330, 135, 50];
export function seriesColor(index: number) {
  return `oklch(from var(--chart-1) l .14 ${hues[index % hues.length]})`;
}

const metricHues: Record<string, number> = {
  logged_in_count: 160, online: 160, guest_count: 250, active_sessions: 305, voice_playing: 35,
  running_tasks: 75, online_peak: 75, average_online_minutes: 250,
  dau: 305, wau: 210, mau: 75, new_users: 210, d1_retention: 350,
  active_works: 35, feature_calls: 275, calls: 275, conversation_turns: 275,
  likes: 350, collections: 75, heat: 35, total_tokens: 275, request_count: 250,
  // Product usage codes mirror DASHBOARD_FEATURES; aliases retain the works chart colours.
  session_progress: 160, session_memory: 185, session_save: 210, identity_mask: 305,
  speaker_click: 50, conversation_turn: 275, regenerate: 25, background_setting: 250,
  inner_os: 330, work_view: 135, work_like: 350, work_collection: 75, work_share: 110,
};

/** A metric keeps its colour when moved between cards, legends and charts. */
export function metricColor(field: string, fallbackIndex = 0) {
  const hue = metricHues[field];
  return hue == null ? seriesColor(fallbackIndex) : `oklch(from var(--chart-1) l .14 ${hue})`;
}
