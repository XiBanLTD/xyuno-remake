import type { ReactNode } from "react";

export function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return <label className="inline-flex h-8 w-fit min-w-0 max-w-full items-center gap-1.5 rounded-md border border-input bg-transparent px-2 text-sm shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30 [&>:is(input,[data-slot=select-trigger])]:h-full [&>:is(input,[data-slot=select-trigger])]:min-w-0 [&>input]:w-40 [&>input[type=date]]:w-32 [&>[data-slot=select-trigger]]:w-auto [&>[data-slot=select-trigger]]:max-w-48 [&>:is(input,[data-slot=select-trigger])]:border-0 [&>:is(input,[data-slot=select-trigger])]:bg-transparent [&>:is(input,[data-slot=select-trigger])]:px-0 [&>:is(input,[data-slot=select-trigger])]:text-foreground [&>:is(input,[data-slot=select-trigger])]:shadow-none [&>:is(input,[data-slot=select-trigger])]:ring-0 [&>:is(input,[data-slot=select-trigger])]:outline-none">
    <span className="shrink-0 whitespace-nowrap text-muted-foreground">{label}</span>
    {children}
  </label>;
}
