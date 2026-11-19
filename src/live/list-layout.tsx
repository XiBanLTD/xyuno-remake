import type { ReactNode } from "react";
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

export function ListPageHeader({ title, description, actions, tabs }: {
  title: string; description?: string; actions?: ReactNode; tabs?: ReactNode;
}) {
  return <header className="grid min-w-0 gap-5">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {description && <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
    {tabs}
  </header>;
}

export function ListPanel({ children }: { children: ReactNode }) {
  return <section aria-label="列表结果与操作" className="grid min-w-0 content-start gap-4 rounded-xl border bg-card p-3 text-card-foreground sm:p-5">
    {children}
  </section>;
}

export function ListFooter({ summary, children }: { summary?: ReactNode; children?: ReactNode }) {
  return <footer className="flex flex-wrap items-center gap-x-4 gap-y-2">
    {summary && <p className="text-sm text-muted-foreground">{summary}</p>}
    {children && <div className="ms-auto flex items-center gap-2">{children}</div>}
  </footer>;
}

export const listTable = "min-w-0 overflow-hidden rounded-lg border-y [&_thead]:bg-muted/65 [&_th]:h-10 [&_th]:text-muted-foreground [&_td]:h-12";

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

// The search button submits the enclosing filter form, as does Enter in the field.
export function ListSearch({ value, onChange, placeholder }: {
  value: string; onChange: (value: string) => void; placeholder: string;
}) {
  return <div className="relative min-w-0 flex-[2_1_13rem]">
    <button type="submit" aria-label="查询" title="查询" className="absolute inset-y-0 start-0 grid w-9 place-items-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      <ListIcon name="search" />
    </button>
    <Input aria-label="搜索" placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} className="h-10 ps-9" />
  </div>;
}
