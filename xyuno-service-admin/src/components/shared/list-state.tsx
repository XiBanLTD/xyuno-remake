import { DeferredLoading } from "@xinyuzhou/admin-ui";
import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";

export function ListState({ title, text, error, action, illustration }: {
  title: string;
  text?: string;
  error?: boolean;
  action?: ReactNode;
  illustration?: ReactNode;
}) {
  return <div className="flex min-h-64 flex-col items-center justify-center px-6 py-12 text-center">
    {illustration}
    <div role={error ? "alert" : "status"}>
      <h3 className="text-sm font-medium">{title}</h3>
      {text && <p className="mt-2 max-w-lg break-words text-sm leading-6 text-muted-foreground">{text}</p>}
    </div>
    {action && <div className="mt-4">{action}</div>}
  </div>;
}

export function ListLoading({ label }: { label: string }) {
  return <DeferredLoading><div className="space-y-4 p-6" role="status">
    {[0, 1, 2, 3].map(row => <Skeleton key={row} aria-hidden="true" className="h-9 bg-muted motion-reduce:animate-none" />)}
    <p className="text-sm text-muted-foreground">{label}</p>
  </div></DeferredLoading>;
}
