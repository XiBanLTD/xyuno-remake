import { ListLoadingLayout, ListState as SharedListState } from "@xinyuzhou/admin-ui";
import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";

export function ListState({ title, text, error, action, illustration, compact }: {
  title: string; text?: string; error?: boolean; action?: ReactNode; illustration?: ReactNode; compact?: boolean;
}) {
  return <SharedListState title={title} description={text} error={error} action={action} icon={illustration} compact={compact} />;
}

export function ListLoading({ label, compact }: { label: string; compact?: boolean }) {
  return <ListLoadingLayout label={label} compact={compact}
    skeleton={<Skeleton aria-hidden="true" className="h-9 bg-muted motion-reduce:animate-none" />} />;
}
