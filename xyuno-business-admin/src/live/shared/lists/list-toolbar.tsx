import type { ReactNode } from "react";
import { ListIcon } from "./list-layout";
import { Button } from "@/components/ui/button";

export const filterFields = "flex min-w-0 max-w-full flex-wrap items-center gap-2";

export function ListToolbar({ children, actions, refresh, columnEditor, loading, below, embedded }: {
  children?: ReactNode;
  actions?: ReactNode;
  columnEditor?: ReactNode;
  below?: ReactNode;
  embedded?: boolean;
  refresh: () => void;
  loading?: boolean;
}) {
  return (
    <section aria-label="筛选与操作" className={embedded ? "min-w-0" : "min-w-0 rounded-xl border bg-card p-4"}>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {children}
        <div className="ms-auto flex flex-wrap items-center justify-end gap-2 self-start">
          {actions}
          <Button type="button" variant="outline" size={embedded ? "icon" : "default"} disabled={loading} onClick={refresh} aria-label="刷新" title="刷新">
            {embedded ? <ListIcon name="refresh" /> : "刷新"}
          </Button>
          {columnEditor}
        </div>
      </div>
      {below}
    </section>
  );
}
