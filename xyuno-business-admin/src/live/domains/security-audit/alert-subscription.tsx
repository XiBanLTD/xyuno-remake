import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { GuardedDialog } from "@/components/shared/dialog";
import { useAdmin } from "../../auth/session";
import { adminRequest, rows, str, type Row } from "../../infra/api";
import { useResourceRead } from "../../infra/resource";
import { canReviewRisk } from "../../security-audit-risk-reviews";
import { auditTime } from "./metrics";

export const alertKindNames: Record<string, string> = { r4_exposure: "严重事件已曝光", guardrail_bypass: "强制防护绕过", guardrail_unavailable: "防护持续不可用" };
const levelNames: Record<string, string> = { R4: "R4（严重）", R3: "R3（较高）" };
const list = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const subscriptionPath = "product/security-audit/alert-subscription";
export const alertNoticesPath = "product/security-audit/alert-notices";
/** Alert messages follow the same review permission as the alert list. */
export const mayFollowAlerts = (profile: Row) => canReviewRisk(profile) || profile.role === "superadmin";

/** The operator's own in-app alert subscription; nothing is delivered outside the console. */
export function AlertSubscriptionDialog({ close }: { close: () => void }) {
  const { token } = useAdmin();
  const read = useResourceRead(subscriptionPath, false);
  const [kinds, setKinds] = useState<string[]>();
  const [levels, setLevels] = useState<string[]>();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { if (read.data && !kinds) { setKinds(list(read.data.kinds)); setLevels(list(read.data.levels)); } }, [read.data]);
  const initial = read.data ? JSON.stringify([list(read.data.kinds).sort(), list(read.data.levels).sort()]) : "";
  const dirty = !!kinds && JSON.stringify([[...kinds].sort(), [...(levels ?? [])].sort()]) !== initial;
  const toggle = (list: string[], value: string) => list.includes(value) ? list.filter(item => item !== value) : [...list, value];
  async function save() {
    setBusy(true); setError("");
    try {
      await adminRequest(token, subscriptionPath, "POST", { kinds, levels });
      toast.success("告警订阅已保存。");
      close();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <GuardedDialog title="告警订阅" description="订阅的告警会出现在消息中心，只在本系统内提醒，不发送短信或邮件。" onClose={close} dirty={dirty} busy={busy}
    footer={<Button disabled={busy || !kinds || !dirty} onClick={() => void save()}>保存订阅</Button>}>
    {read.error && <p role="alert" className="text-sm text-destructive">{read.error} <Button size="sm" variant="outline" onClick={read.refresh}>重试</Button></p>}
    {!read.data && !read.error && <p role="status" className="text-sm text-muted-foreground">正在读取订阅…</p>}
    {kinds && levels && <div className="grid gap-4 text-sm">
      {read.data?.defaulted === true && <p className="text-muted-foreground">尚未保存过订阅，当前为默认设置：全部类别的 R4 告警。</p>}
      <fieldset className="grid gap-2" disabled={busy}><legend className="mb-1 font-medium">告警类别</legend>
        {Object.entries(alertKindNames).map(([value, label]) => <label key={value} className="flex items-center gap-2">
          <Checkbox checked={kinds.includes(value)} onCheckedChange={() => setKinds(toggle(kinds, value))} />{label}</label>)}
      </fieldset>
      <fieldset className="grid gap-2" disabled={busy}><legend className="mb-1 font-medium">告警等级</legend>
        {Object.entries(levelNames).map(([value, label]) => <label key={value} className="flex items-center gap-2">
          <Checkbox checked={levels.includes(value)} onCheckedChange={() => setLevels(toggle(levels, value))} />{label}</label>)}
      </fieldset>
      {(!kinds.length || !levels.length) && <p className="text-muted-foreground">未选择类别或等级时，不会收到告警提醒。</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>}
  </GuardedDialog>;
}

/** Subscribed alerts in the message center; read marks only move forward to the newest shown alert. */
export function AlertNotices({ resource, onRead }: { resource: { data?: Row; error?: string; refresh: () => void }; onRead?: () => void }) {
  const { token } = useAdmin();
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState(false);
  const items = rows(resource.data?.items);
  const unread = Number(resource.data?.unread_count ?? 0);
  async function markAll() {
    const newest = str(items[0]?.last_at);
    if (!newest) return;
    setBusy(true);
    try { await adminRequest(token, alertNoticesPath + "/read", "POST", { before: newest }); resource.refresh(); onRead?.(); }
    catch (cause) { toast.error("未能标记告警已读：" + (cause as Error).message); }
    finally { setBusy(false); }
  }
  return <section aria-label="安全告警" className="grid gap-2 rounded-lg border p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">安全告警{unread > 0 && <span className="ms-2 rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{unread}</span>}</h2>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => setSettings(true)}>订阅设置</Button>
        <Button size="sm" variant="outline" disabled={busy || unread === 0} onClick={() => void markAll()}>告警标为已读</Button>
      </div>
    </div>
    {resource.error && <p role="alert" className="text-sm text-destructive">{resource.error} <Button size="sm" variant="outline" onClick={resource.refresh}>重试</Button></p>}
    {resource.data && !items.length && <p className="text-sm text-muted-foreground">暂无订阅范围内的未关闭告警。</p>}
    {items.length > 0 && <ul className="divide-y">{items.map(item => <li key={str(item.id)}>
      <Link to="/$module" params={{ module: "audit-dashboard" }} search={{ audit_view: "operations", ...(item.status === "open" ? { alert_status: "open" } : {}) }}
        className="grid gap-0.5 rounded px-2 py-2 hover:bg-muted focus-visible:outline-ring">
        <span className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
          <span className="flex items-center gap-2">{item.read !== true && <span aria-label="未读" className="size-1.5 rounded-full bg-primary" />}
            {alertKindNames[str(item.kind)] || "未知告警"} · {str(item.level)}</span>
          <time className="text-xs font-normal text-muted-foreground" dateTime={str(item.last_at)}>{auditTime(item.last_at)}</time>
        </span>
        <span className="text-xs text-muted-foreground">租户 {str(item.tenant_id)} · 合并 {str(item.count)} 次 · {item.status === "claimed" ? "已认领" : "待认领"}</span>
      </Link></li>)}</ul>}
    {settings && <AlertSubscriptionDialog close={() => { setSettings(false); resource.refresh(); }} />}
  </section>;
}
