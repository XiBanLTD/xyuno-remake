import { display } from "@/api/client";
import { statuses } from "@/app/modules";
import { Badge } from "@/components/ui/badge";
import { TableText } from "@/components/ui/table";

const statusColors: Record<string, string> = {
  pending: "var(--warning)",
  queued: "var(--warning)",
  success: "var(--success)",
  succeeded: "var(--success)",
  active: "var(--success)",
  processing: "var(--info)",
  error: "var(--destructive)",
  已启用: "var(--success)",
  pending_reconcile: "var(--warning)",
  unbinding: "var(--info)",
  已确认: "var(--success)",
  正常: "var(--success)",
  未确认: "var(--warning)",
  已过期: "var(--warning)",
  同步失败: "var(--destructive)",
  低余额: "var(--destructive)",
  completed: "var(--success)",
  synced: "var(--success)",
  available: "var(--success)",
  bound: "var(--success)",
  activated: "var(--success)",
  running: "var(--info)",
  syncing: "var(--info)",
  uncertain: "var(--warning)",
  failed: "var(--destructive)",
};

export function statusColor(status: string) {
  return Object.hasOwn(statusColors, status)
    ? statusColors[status]
    : "var(--muted-foreground)";
}

export function StatusBadge({ value, field, inTable }: { value: unknown; field?: string; inTable?: boolean }) {
  const status = display(value);
  let color = statusColor(status);
  if (status === "true" || status === "false") {
    if (field === "binding_matches" && status === "false") color = "var(--warning)";
    else if ((field === "disabled" && status === "false") ||
             (field !== "disabled" && status === "true")) color = "var(--success)";
  }
  return (
    <Badge variant="outline" className="border-current/25 bg-current/5" style={{ color }}>
      {inTable ? <TableText>{statuses[status] || status}</TableText> : statuses[status] || status}
    </Badge>
  );
}
