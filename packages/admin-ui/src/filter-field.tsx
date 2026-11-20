import type { ReactNode } from "react";

export function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return <label className="inline-flex h-9 min-w-0 max-w-full items-center gap-2 rounded-md border border-input bg-transparent ps-3 pe-2 text-sm shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30 [&>:is(input,select)]:h-full [&>:is(input,select)]:min-w-0 [&>:is(input,select)]:flex-1 [&>:is(input,select)]:border-0 [&>:is(input,select)]:bg-transparent [&>:is(input,select)]:px-0 [&>:is(input,select)]:text-foreground [&>:is(input,select)]:shadow-none [&>:is(input,select)]:ring-0 [&>:is(input,select)]:outline-none">
    <span className="shrink-0 whitespace-nowrap text-muted-foreground">{label}</span>
    {children}
  </label>;
}
