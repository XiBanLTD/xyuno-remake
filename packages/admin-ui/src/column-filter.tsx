import { Checkbox } from './checkbox'
import * as Popover from "@radix-ui/react-popover";
import type { ReactNode } from "react";

export type ColumnFilter = {
  options: readonly (readonly [value: string, label: string])[];
  values: readonly string[];
  onChange: (values: string[]) => void;
};

export function ColumnFilterButton({ label, children, filter }: {
  label: string; children: ReactNode; filter: ColumnFilter;
}) {
  const { options, values, onChange } = filter;
  return <Popover.Root>
    <Popover.Trigger type="button" aria-label={`筛选${label}，${values.length ? "已选 " + values.length + " 项" : "全部"}`}
      className={`inline-flex min-h-8 items-center gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-ring ${values.length ? "text-primary" : "hover:text-foreground"}`}>
      {children}
      {/* IconMCP, filter, generic set (outline). */}
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4.346 3 L11.654 3 C12.495 3 12.96 3.975 12.431 4.629 L9.723 7.975 C9.579 8.153 9.5 8.375 9.5 8.604 L9.5 11.382 C9.5 12.125 8.718 12.609 8.053 12.276 L7.053 11.776 C6.714 11.607 6.5 11.261 6.5 10.882 L6.5 8.604 C6.5 8.375 6.421 8.153 6.277 7.975 L3.569 4.629 C3.04 3.975 3.505 3 4.346 3 Z" />
      </svg>{values.length > 0 && <span className="text-xs tabular-nums">{values.length}</span>}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content aria-label={label + "筛选"} align="start" sideOffset={4} className="z-50 grid min-w-36 gap-1 rounded-md border bg-popover p-2 text-sm text-popover-foreground shadow-md">
        {options.map(([key, text]) => <label key={key} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-accent">
          <Checkbox className="accent-primary" checked={values.includes(key)} onCheckedChange={checked =>
            onChange(checked === true ? [...values, key] : values.filter(v => v !== key))} />{text}
        </label>)}
        <button type="button" disabled={!values.length} className="border-t px-2 pt-2 text-start text-primary disabled:text-muted-foreground"
          onClick={() => onChange([])}>清除筛选</button>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
