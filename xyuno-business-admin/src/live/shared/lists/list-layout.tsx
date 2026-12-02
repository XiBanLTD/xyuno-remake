import type { ReactNode } from "react";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import search from "@/assets/icons/search.svg";
import plus from "@/assets/icons/plus.svg";
import refresh from "@/assets/icons/refresh.svg";
import user from "@/assets/icons/user.svg";

const icons = { search, plus, refresh, user };
export function ListIcon({ name, large }: { name: keyof typeof icons; large?: boolean }) {
  return <span aria-hidden="true" className={`inline-block shrink-0 bg-current ${large ? "size-12" : "size-4"}`}
    style={{ mask: `url("${icons[name]}") center / contain no-repeat` }} />;
}

export { ListPageHeader, ListPanel, listTable } from "@xinyuzhou/admin-ui";

export function ListFooter({ summary, children }: { summary?: ReactNode; children?: ReactNode }) {
  return <footer className="flex flex-wrap items-center gap-x-4 gap-y-2">
    {summary && <p className="text-sm text-muted-foreground">{summary}</p>}
    {children && <div className="ms-auto flex items-center gap-2">{children}</div>}
  </footer>;
}

export function ListEmpty({ title, description, action, icon }: {
  title: string; description?: string; action?: ReactNode; icon?: ReactNode;
}) {
  return <div className="flex min-h-52 flex-col items-center justify-center px-3 py-9 text-center sm:min-h-[clamp(16rem,39vh,27rem)]">
    {icon && <div className="mb-4 text-muted-foreground/65">{icon}</div>}
    <h2 className="text-lg font-semibold">{title}</h2>
    {description && <p className="mt-2 text-sm text-muted-foreground">{description}</p>}
    {action && <div className="mt-5">{action}</div>}
  </div>;
}

export function ListLoading() {
  return <DeferredLoading><div role="status" aria-busy="true" className="space-y-3 p-3">
    <span className="sr-only">加载中</span>
    {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} aria-hidden="true" className="h-9 bg-muted motion-reduce:animate-none" />)}
  </div></DeferredLoading>;
}

// The search button submits the enclosing filter form, as does Enter in the field.
export function ListSearch({ value, onChange, placeholder }: {
  value: string; onChange: (value: string) => void; placeholder: string;
}) {
  return <div className="relative w-56 min-w-0 max-w-full">
    <button type="submit" aria-label="查询" title="查询" className="absolute inset-y-0 start-0 grid w-9 place-items-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      <ListIcon name="search" />
    </button>
    <Input aria-label="搜索" placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} className="h-8 ps-9" />
  </div>;
}
