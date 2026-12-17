import type { ReactNode } from "react";

type HeaderProps = {
  title?: string;
  description?: string;
  actions?: ReactNode;
  tabs?: ReactNode;
};

export function ListPageHeader({ title, description, actions, tabs }: HeaderProps) {
  const buttons = actions && <div className={`ms-auto flex flex-wrap items-center gap-2${tabs ? " pb-3" : ""}`}>{actions}</div>;
  return <header className="grid min-w-0 gap-5">
    {(title || description || (!tabs && actions)) && <div className="flex flex-wrap items-center justify-between gap-4">
      {(title || description) && <div className="grid gap-1.5">
        {title && <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>}
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>}
      {!tabs && buttons}
    </div>}
    {tabs && buttons ? <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b">
      {tabs}{buttons}
    </div> : tabs}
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

export function ListToolbarLayout({ children, controls, label, role }: {
  children?: ReactNode;
  controls?: ReactNode;
  label?: string;
  role?: 'group';
}) {
  return <div aria-label={label} role={role} className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
    {children}
    {controls && <div className="ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 self-start">{controls}</div>}
  </div>;
}
