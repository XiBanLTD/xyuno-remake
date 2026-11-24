// Shared recharts styling so every business chart uses the same grid, axes, tooltip and palette.

export const chartTick = { fontSize: 11, fill: "var(--muted-foreground)" };

export const chartAxis = { tick: chartTick, axisLine: false, tickLine: false } as const;

export const chartGrid = { vertical: false, strokeDasharray: "3 5", stroke: "var(--border)" } as const;

export const chartTooltipStyle = {
  background: "var(--popover)", color: "var(--popover-foreground)", borderColor: "var(--border)", fontSize: 12,
};

export const formatCount = (value: unknown) => Number(value).toLocaleString();

export function seriesColor(index: number) {
  // Keep the theme's five base colours; distinguish additional series by mixing neighbours.
  const base = `var(--chart-${(index % 5) + 1})`;
  if (index < 5) return base;
  const neighbour = `var(--chart-${((index + Math.floor(index / 5)) % 5) + 1})`;
  return `color-mix(in srgb, ${base} 60%, ${neighbour})`;
}
