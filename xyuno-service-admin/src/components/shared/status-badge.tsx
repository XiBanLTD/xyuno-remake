import type { BadgeTone } from '@xinyuzhou/admin-ui';
import { display } from "@/api/client";
import { statuses } from "@/app/modules";
import { Badge } from "@/components/ui/badge";
import { TableText } from "@/components/ui/table";

const statusTones: Record<string, BadgeTone> = {
  pending: "warning",
  queued: "warning",
  success: "success",
  succeeded: "success",
  active: "success",
  processing: "info",
  error: "danger",
  已启用: "success",
  pending_reconcile: "warning",
  unbinding: "info",
  已确认: "success",
  正常: "success",
  未确认: "warning",
  已过期: "warning",
  同步失败: "danger",
  低余额: "danger",
  completed: "success",
  synced: "success",
  available: "success",
  bound: "success",
  activated: "success",
  running: "info",
  syncing: "info",
  uncertain: "warning",
  failed: "danger",
};

export function statusTone(status: string): BadgeTone {
  return Object.hasOwn(statusTones, status) ? statusTones[status] : 'neutral';
}

export function statusColor(status: string) {
  const tone = statusTone(status);
  return `var(--${tone === 'danger' ? 'destructive' : tone === 'neutral' ? 'muted-foreground' : tone})`;
}

export function StatusBadge({ value, field, label, inTable }: { value: unknown; field?: string; label?: string; inTable?: boolean }) {
  const status = display(value);
  const text = label ?? statuses[status] ?? status;
  let tone = statusTone(status);
  if (status === "true" || status === "false") {
    if (field === "binding_matches" && status === "false") tone = "warning";
    else if ((field === "disabled" && status === "false") ||
             (field !== "disabled" && status === "true")) tone = "success";
  }
  return (
    <Badge tone={tone}>
      {inTable ? <TableText>{text}</TableText> : text}
    </Badge>
  );
}
