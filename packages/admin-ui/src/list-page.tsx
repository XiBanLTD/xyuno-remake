import type { ReactNode } from "react";

type HeaderProps = {
  title?: string;
  description?: string;
  actions?: ReactNode;
  tabs?: ReactNode;
};

export function ListPageHeader({ title, description, actions, tabs }: HeaderProps) {
  return <header className="grid min-w-0 gap-5">
    {(title || description || actions) && <div className="flex flex-wrap items-center justify-between gap-4">
      {(title || description) && <div className="grid gap-1.5">
        {title && <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>}
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>}
      {actions && <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div>}
    </div>}
    {tabs}
  </header>;
}

export function ListPanel({ label = "列表结果与操作", children }: { label?: string; children: ReactNode }) {
  return <section aria-label={label} className="grid min-w-0 content-start gap-4 rounded-xl border bg-card p-3 text-card-foreground sm:p-5">
    {children}
  </section>;
}

export function ListPage({ title, description, actions, tabs, label, filters, children, pagination }: HeaderProps & {
  label?: string;
  filters?: ReactNode;
  children: ReactNode;
  pagination?: ReactNode;
}) {
  return <>
    {(title || description || actions || tabs) && <ListPageHeader title={title} description={description} actions={actions} tabs={tabs} />}
    <ListPanel label={label}>
      {filters}
      {children}
      {pagination}
    </ListPanel>
  </>;
}
