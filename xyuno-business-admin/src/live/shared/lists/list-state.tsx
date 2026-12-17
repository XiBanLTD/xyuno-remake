import { DeferredLoading, ListState, ListLoadingLayout } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { RequestNotification } from "./request-notification";
import { Skeleton } from "@/components/ui/skeleton";
export { ListState };

export function ListLoading({ label, compact }: { label?: string; compact?: boolean } = {}) {
  return <ListLoadingLayout label={label} compact={compact}
    skeleton={<Skeleton aria-hidden="true" className="h-9 bg-muted motion-reduce:animate-none" />} />;
}


export function ListReadState({ loading, error, retained, retry, label, compact }: {
  loading: boolean; error?: string; retained: boolean; retry: () => void; label: string; compact?: boolean;
}) {
  return <>
    <RequestNotification message={loading ? undefined : error} retained={retained} onRetry={retained ? retry : undefined} />
    {retained ? loading && <DeferredLoading><span role="status" className="sr-only">正在刷新{label}</span></DeferredLoading>
      : loading ? <ListLoading label={`正在加载${label}`} compact={compact} />
      : error ? <ListState title={`未能加载${label}`} compact={compact} action={<Button type="button" variant="outline" onClick={retry}>重试</Button>} /> : null}
  </>;
}
