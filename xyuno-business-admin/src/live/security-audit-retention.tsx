import { useRef, useState, type KeyboardEvent } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { UnitInput } from "@/components/ui/unit-input";
import { ApiError, adminRequest, object, type Row } from "./infra/api";
import { useAdmin } from "./auth/session";

const base = "product/security-audit";
const limitMessage = "保留天数须为 1 至 3650 的整数。";
const conflictMessage = "保留期设置已变更。请关闭后刷新页面，核对最新设置再编辑。";

type Key = "audit_days" | "moderation_request_days";
type Days = Record<Key, number>;
const fields: { key: Key; label: string; name: string; help: string }[] = [
  { key: "audit_days", label: "审计记录保留天数", name: "审计记录", help: "超过该天数的审计记录在每小时清理时删除。被未结复核或未关闭告警引用的记录保留。" },
  { key: "moderation_request_days", label: "检测去重记录保留天数", name: "检测去重记录", help: "超过该天数的检测去重与请求绑定记录在每小时清理时删除。" },
];
const parseDays = (text: string) => /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
const valid = (days: number) => Number.isInteger(days) && days >= 1 && days <= 3650;

/** Reads the `retention` block of the settings response. */
export function retentionOf(data: Row | undefined) {
  const retention = object(data?.retention);
  if (typeof retention.audit_days !== "number" || typeof retention.moderation_request_days !== "number") return undefined;
  return {
    audit_days: retention.audit_days, moderation_request_days: retention.moderation_request_days,
    revision: Number(retention.revision), updated_by: retention.updated_by == null ? "" : String(retention.updated_by),
    updated_at: retention.updated_at == null ? "" : String(retention.updated_at),
  };
}

export function RetentionDialog({ data, close, saved }: { data: Row; close: () => void; saved: () => void }) {
  const { token } = useAdmin();
  // Frozen at open: a background refresh must neither change the dirty baseline nor the revision being submitted.
  const [initial] = useState(() => retentionOf(data)!);
  const [text, setText] = useState<Record<Key, string>>({ audit_days: String(initial.audit_days), moderation_request_days: String(initial.moderation_request_days) });
  const [step, setStep] = useState<"edit" | "confirm">("edit");
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const values: Days = { audit_days: parseDays(text.audit_days), moderation_request_days: parseDays(text.moderation_request_days) };
  const dirty = fields.some(({ key }) => values[key] !== initial[key]);
  const shrunk = fields.filter(({ key }) => values[key] < initial[key]);

  async function submit() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      if (unknown) {
        const current = retentionOf(await adminRequest(token, base + "/settings"));
        if (current && fields.every(({ key }) => current[key] === values[key])) { saved(); return; }
        setError("当前设置与提交内容不同。请核对下列输入并联系管理员确认原请求；为避免覆盖，不会自动重试。");
      } else {
        await adminRequest(token, base + "/settings/retention", "PATCH", { revision: initial.revision, ...values });
        saved();
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        setConflict(true);
        setError(failure.code === "revision_conflict" ? conflictMessage : failure.message);
      } else {
        if (failure instanceof ApiError && failure.uncertain) setUnknown(true);
        setError((failure as Error).message);
      }
    } finally { lock.current = false; setBusy(false); }
  }
  function review() {
    if (!fields.every(({ key }) => valid(values[key]))) { setError(limitMessage); return; }
    setError("");
    if (shrunk.length) setStep("confirm"); else void submit();
  }
  const primary = unknown ? submit : step === "confirm" ? submit : review;
  const confirming = step === "confirm" && !unknown;
  return <GuardedDialog title="编辑保留期" onClose={close} dirty={dirty} busy={busy || unknown}
    footer={<>
      {confirming && <Button variant="outline" disabled={busy} onClick={() => { setStep("edit"); setError(""); }}>返回修改</Button>}
      <Button key={confirming ? "confirm" : "primary"} autoFocus={confirming} disabled={busy || !dirty || conflict} onClick={primary}>
        {busy ? "处理中…" : unknown ? "核实设置结果" : confirming ? "确认保存" : "保存"}
      </Button></>}>
    <div className="grid gap-3" onKeyDown={(event: KeyboardEvent) => { if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); if (!busy && dirty && !conflict) void primary(); } }}>
      {confirming
        ? <div className="grid gap-2 text-sm" aria-label="确认缩短保留期">
          {shrunk.map(({ key, name }) => <p key={key} className="leading-6"><strong>{name}将只保留最近 {values[key]} 天。</strong>{values[key]} 天前的{name}将在下一次每小时清理时删除，删除后不可恢复。</p>)}
        </div>
        : fields.map(({ key, label, help }) => <div key={key} className="admin-form-field">
          <div className="grid gap-1"><label htmlFor={"audit-retention-" + key} className="font-medium">{label}</label><p id={"audit-retention-" + key + "-help"} className="text-xs leading-5 text-muted-foreground">{help}</p></div>
          <div className="admin-form-control"><UnitInput unit="天" autoFocus={key === "audit_days"} id={"audit-retention-" + key} type="number" min={1} max={3650} step={1} value={text[key]} disabled={busy || unknown}
            aria-describedby={"audit-retention-" + key + "-help"} onChange={event => setText({ ...text, [key]: event.target.value })} /></div>
        </div>)}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {unknown && <p role="status" className="text-sm">保存结果待确认。请核实当前设置，勿重复提交。</p>}
    </div>
  </GuardedDialog>;
}
