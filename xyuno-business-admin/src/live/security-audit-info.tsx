import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function AuditScopeInfo({ children, label = "统计口径" }: { children: ReactNode; label?: string }) {
  return <Popover><PopoverTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-6 rounded-full border text-xs text-muted-foreground" aria-label={"查看" + label}>!</Button></PopoverTrigger><PopoverContent align="end" aria-label={label} className="w-80 max-w-[calc(100vw-2rem)] text-xs leading-6"><p className="mb-2 font-semibold">{label}</p><div className="grid gap-2 text-muted-foreground">{children}</div></PopoverContent></Popover>;
}
