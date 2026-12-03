import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/shared/ui";
import { str, type Row } from "../../infra/api";
import { defaultInviteText, inviteMessage, inviteStatusName, inviteStatusTone } from "./invite-content";
import { display, label } from "../../shared/display";

export function InviteDetails({ row }: { row: Row }) {
  return <div className="grid min-w-0 gap-4">
    <section className="min-w-0 rounded-lg border bg-muted/30 p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">邀请码</h3>
        <Badge tone={inviteStatusTone(row)}>{inviteStatusName(row)}</Badge>
        <div className="ms-auto"><InviteCopy row={row} disabled={row.state !== "active" || !!row.used_by} /></div>
      </div>
      <code className="block wrap-anywhere font-mono text-base font-semibold tracking-wide">{str(row.code)}</code>
      <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-muted-foreground">{str(row.share_text ?? defaultInviteText)}</p>
    </section>
    <InviteFields row={row} fields={["policy_tenant_id", "created_at", ...(row.used_by || row.used_at ? ["used_by", "used_at"] : [])]} />
    <section className="space-y-3 border-t pt-3">
      <h3 className="text-sm font-medium">记录信息</h3>
      <InviteFields row={row} fields={["id", "revision"]} />
    </section>
  </div>;
}

function InviteFields({ row, fields }: { row: Row; fields: string[] }) {
  return <dl className="grid min-w-0 gap-x-5 gap-y-3 text-sm min-[480px]:grid-cols-2">
    {fields.map(key => (
      <div key={key} className="grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] items-baseline min-[480px]:block">
        <dt className="text-xs text-muted-foreground">{label(key)}</dt>
        <dd className="wrap-anywhere min-[480px]:mt-0.5">{display(row[key], key)}</dd>
      </div>
    ))}
  </dl>;
}

export function InviteCopy({ row, disabled = false }: { row: Row; disabled?: boolean }) {
  async function copy() {
    const message = inviteMessage(row);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(message);
      } else {
        const field = document.createElement("textarea");
        const focus = document.activeElement as HTMLElement | null;
        field.value = message;
        field.style.cssText = "position:fixed;opacity:0";
        (document.querySelector("[role=dialog]") ?? document.body).append(field);
        try {
          field.select();
          if (!document.execCommand("copy")) throw Error();
        } finally {
          field.remove();
          focus?.focus();
        }
      }
      toast.success("已复制邀请文案和邀请码");
    } catch {
      toast.error("复制失败，可在邀请码详情中手动复制。");
    }
  }
  return <Button size="sm" variant="outline" disabled={disabled} onClick={() => void copy()}>一键复制</Button>;
}
