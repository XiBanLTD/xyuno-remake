import type { ComponentProps, ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { LoginFieldIcon } from "./login-field-icon";

type LoginFieldProps = ComponentProps<typeof Input> & {
  id: string;
  label: string;
  icon: ComponentProps<typeof LoginFieldIcon>["name"];
  action?: ReactNode;
};

export function LoginField({ id, label, icon, action, className, ...props }: LoginFieldProps) {
  return <div className="relative min-w-0">
    <label className="sr-only" htmlFor={id}>{label}</label>
    <LoginFieldIcon name={icon} className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
    <Input {...props} id={id} placeholder={`请输入${label}`} className={cn("h-12 rounded-xl bg-background/70 ps-11", className)} />
    {action}
  </div>;
}
