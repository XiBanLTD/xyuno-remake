import type { ReactNode } from "react";
import { SectionCard } from "../section-card";
import { ListState } from "../lists/list-layout";

/** Presentation only: callers keep ranges, legends, readings and request state. */
export function ChartPanel({ title, titleAccessory, actions, children, empty = false, emptyLabel = "暂无趋势数据" }: {
  title?: string; titleAccessory?: ReactNode; actions?: ReactNode; children?: ReactNode; empty?: boolean; emptyLabel?: string;
}) {
  const content = empty ? <ListState compact title={emptyLabel} /> : children;
  return title ? <SectionCard title={title} titleAccessory={titleAccessory} actions={actions}>{content}</SectionCard>
    : <div className="min-w-0">{actions}{content}</div>;
}
