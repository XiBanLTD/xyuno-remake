import { cloneElement, type ReactElement, type ReactNode } from "react";
import { DeferredLoading } from "./deferred-loading";

export type ListStateProps = {
  title: string; description?: string; action?: ReactNode; icon?: ReactNode; compact?: boolean; error?: boolean;
};

export function ListState({ title, description, action, icon, compact = false, error = false }: ListStateProps) {
  return <div className={`flex min-w-0 flex-col items-center justify-center px-4 text-center ${compact ? "min-h-36 py-6" : "min-h-52 py-9 sm:min-h-64"}`}>
    {icon && <div className="mb-4 max-w-full text-muted-foreground">{icon}</div>}
    <div role={error ? "alert" : "status"} className="min-w-0 max-w-full">
      <h3 className="break-words text-sm font-medium">{title}</h3>
      {description && <p className="mt-2 max-w-lg break-words text-sm leading-6 text-muted-foreground">{description}</p>}
    </div>
    {action && <div className="mt-4 flex max-w-full flex-wrap justify-center gap-2">{action}</div>}
  </div>;
}

export function ListLoadingLayout({ label, compact = false, skeleton }: { label?: string; compact?: boolean; skeleton: ReactElement }) {
  return <DeferredLoading><div role="status" aria-busy="true" className={`space-y-3 ${compact ? "p-3" : "p-4"}`}>
    {Array.from({ length: compact ? 3 : 5 }, (_, index) => cloneElement(skeleton, { key: index }))}
    <p className={label ? "text-sm text-muted-foreground" : "sr-only"}>{label ?? "加载中"}</p>
  </div></DeferredLoading>;
}
// Note under a list whose read returned only the latest rows; the server reports this with has_more and the list has no paging.
export function ListTruncatedNotice({ shown, noun }: { shown: number; noun: string }) {
  return <p role="status" className="text-sm text-muted-foreground">仅显示最近 {shown} 条{noun}，更早的记录未列出。</p>;
}
