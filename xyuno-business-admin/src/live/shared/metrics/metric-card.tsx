import type { ReactNode } from "react";
import { MetricLabel } from "./metric-help";

/** Display only: callers retain formatting, units, navigation and sampling semantics. */
type MetricCardProps = {
  label: string;
  description?: string;
  value: ReactNode;
  className?: string;
  titleClassName?: string;
  valueClassName?: string;
  titlePrefix?: ReactNode;
  metricKey?: string;
  children?: ReactNode;
};

export function MetricCard({
  label, description, value, titlePrefix, metricKey, children,
  className = "min-w-0 rounded-lg border bg-card px-4 py-3",
  titleClassName = "mb-1 text-xs text-muted-foreground",
  valueClassName = "text-2xl font-semibold tabular-nums",
}: MetricCardProps) {
  return <div className={className} data-metric={metricKey}>
    <dt className={titleClassName}>{titlePrefix}<MetricLabel label={label} description={description} /></dt>
    <dd className={valueClassName}>{value ?? "—"}</dd>
    {children}
  </div>;
}
