import type { ReactNode } from "react";
import { ListPanel } from "@xinyuzhou/admin-ui";

/** Content-sized dashboard section; scrolling remains an explicit caller choice. */
export function SectionCard({ title, titleAccessory, actions, children }: {
  title: string; titleAccessory?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return <ListPanel label={title}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="inline-flex items-center gap-1 text-lg font-semibold">{title}{titleAccessory}</h2>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
    {children}
  </ListPanel>;
}
