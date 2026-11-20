import type { ReactNode } from "react";

export function ListToolbar({ children, refresh, editor }: { children: ReactNode; refresh?: ReactNode; editor?: ReactNode }) {
  return <div aria-label="列表工具栏" role="group" className="flex min-w-0 flex-wrap items-center gap-3">
    {children}
    {(refresh || editor) && <div className="ms-auto flex items-center gap-2">{refresh}{editor}</div>}
  </div>;
}
