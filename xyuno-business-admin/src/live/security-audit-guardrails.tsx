import { useRef, useState, type FormEvent } from "react";
import { ListPanel, ListTruncatedNotice, SelectControl } from "@xinyuzhou/admin-ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { UnitInput } from "@/components/ui/unit-input";
import { Textarea } from "@/components/ui/textarea";
import { FormFieldRow } from "./shared/form-field-row";
import { useAdmin } from "./auth/session";
import { adminRequest, ApiError, apiPath, rows, str, type Row } from "./infra/api";

const path = "product/security-audit/guardrail-policies";
const channels = {direct: "Client 直接生成", worker: "后台任务", conversation: "会话", publication: "作品发布", delivery: "对外交付"};
const scenes = {private_chat: "私聊", public_work: "公开作品", external_delivery: "对外交付"};
const directions = {input: "输入", output: "输出"};
const modes = {off: "关闭", observe: "仅记录", enforce: "强制"};
const emptyScope = {tenant_id: "", policy_ref: "", channel: "direct", scene: "private_chat", direction: "input"};
type Scope = typeof emptyScope;
const queryPath = (scope: Scope) => apiPath(path, scope);
const options = (values: Record<string, string>) => Object.entries(values).map(([key, label]) => <option key={key} value={key}>{label}</option>);
const date = (value: string) => value ? new Date(value).toLocaleString("zh-CN", {timeZone: "Asia/Shanghai", hour12: false}) : "—";
const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

function PolicyDialog({token, scope, current, rollback, close, update}: {
  token: string; scope: Scope; current?: Row; rollback?: Row; close: () => void; update: (items: Row[], notice: string) => void;
}) {
  const [mode, setMode] = useState(str(current?.mode) || "enforce");
  const [timeout, setTimeoutValue] = useState(str(current?.timeout_ms) || "5000");
  const [limit, setLimit] = useState(str(current?.requests_per_minute) || "60");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const completed = useRef(false);
  const active = useRef(false);
  const revision = Number(current?.revision ?? 0);
  const changed = mode !== (str(current?.mode) || "enforce") ||
    Number(timeout) !== Number(current?.timeout_ms ?? 5000) ||
    Number(limit) !== Number(current?.requests_per_minute ?? 60);
  const dirty = !!reason.trim() || (!rollback && changed);
  const valid = !!reason.trim() && (!!rollback || (within(Number(timeout), 250, 10000) && within(Number(limit), 1, 10000)));
  const payload = {
    ...scope, revision, reason: reason.trim(),
    ...(rollback ? {target_revision: Number(rollback.revision)} : {mode, timeout_ms: Number(timeout), requests_per_minute: Number(limit)}),
  };
  const finish = (items: Row[], notice: string) => {
    completed.current = true;
    update(items, notice);
  };
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (active.current || (!unknown && (!valid || conflict))) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      if (unknown) {
        const items = rows((await adminRequest(token, queryPath(scope))).items);
        const successor = items.find(item => Number(item.revision) === revision + 1);
        if (!successor) {
          setError("尚未查到下一版本，请稍后继续核实。");
          return;
        }
        const matches = successor.reason === payload.reason && (rollback
          ? Number(successor.rollback_revision) === Number(rollback.revision)
          : successor.mode === mode && Number(successor.timeout_ms) === Number(timeout) &&
            Number(successor.requests_per_minute) === Number(limit) && successor.rollback_revision == null);
        finish(items, matches ? "已核对到对应的策略版本。" : "已有其他策略更新，请核对版本记录。");
        return;
      }
      const result = await adminRequest(token, rollback ? path + "/rollback" : path, rollback ? "POST" : "PATCH", payload);
      finish([result], rollback ? "策略已回退并生成新版本。" : "防护策略已保存。");
    } catch (failure) {
      if (!unknown && failure instanceof ApiError) {
        if (failure.uncertain && ![409, 429].includes(failure.status)) setUnknown(true);
        if (failure.status === 409) setConflict(true);
      }
      setError((failure as Error).message);
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  const locked = busy || unknown;
  return <GuardedDialog title={rollback ? "回退防护策略" : current ? "编辑防护策略" : "新增防护策略"}
    description={rollback ? `从当前第 ${revision} 版回退到第 ${str(rollback.revision)} 版，保存后生成新版本。` : `${scope.tenant_id} / ${scope.policy_ref} · ${directions[scope.direction as keyof typeof directions]}`}
    onClose={close} dirty={dirty} busy={locked} completed={completed}
    footer={<Button type="submit" form="guardrail-policy-form" disabled={busy || (!unknown && (!valid || conflict))}>{busy ? "处理中…" : unknown ? "核实策略版本" : rollback ? "确认回退" : "保存策略"}</Button>}>
    <form id="guardrail-policy-form" className="grid gap-4" onSubmit={submit}>
      {!rollback && <>
        <FormFieldRow label="防护模式" htmlFor="guardrail-mode">{() => <SelectControl id="guardrail-mode" value={mode} disabled={locked} onValueChange={setMode}>{options(modes)}</SelectControl>}</FormFieldRow>
        <FormFieldRow label="检测超时" htmlFor="guardrail-timeout" description="250–10000 的整数">{describedBy => <UnitInput unit="毫秒" className="w-40" id="guardrail-timeout" aria-describedby={describedBy} type="number" min={250} max={10000} value={timeout} disabled={locked} onChange={event => setTimeoutValue(event.target.value)} />}</FormFieldRow>
        <FormFieldRow label="每分钟请求数" htmlFor="guardrail-limit" description="1–10000 的整数">{describedBy => <UnitInput unit="次/分钟" className="w-40" id="guardrail-limit" aria-describedby={describedBy} type="number" min={1} max={10000} value={limit} disabled={locked} onChange={event => setLimit(event.target.value)} />}</FormFieldRow>
      </>}
      <FormFieldRow label={rollback ? "回退原因" : "变更原因"} htmlFor="guardrail-reason">{() => <Textarea id="guardrail-reason" maxLength={1000} value={reason} disabled={locked} onChange={event => setReason(event.target.value)} />}</FormFieldRow>
      {unknown && <p role="status" className="text-sm">请求结果待确认，请核实策略版本。</p>}
      {conflict && <p role="status" className="text-sm">当前版本已变化，请关闭后重新查询。</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  </GuardedDialog>;
}

function PolicyPanel({token}: {token: string}) {
  const [draft, setDraft] = useState(emptyScope);
  const [activeScope, setActiveScope] = useState<Scope>();
  const [items, setItems] = useState<Row[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<{rollback?: Row}>();
  async function load(event: FormEvent) {
    event.preventDefault();
    if (loading || editing) return;
    const scope = {...draft, tenant_id: draft.tenant_id.trim(), policy_ref: draft.policy_ref.trim()};
    if (!scope.tenant_id || !scope.policy_ref) return;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const result = await adminRequest(token, queryPath(scope));
      setActiveScope(scope);
      setItems(rows(result.items));
      setMore(result.has_more === true);
    } catch (failure) {
      setActiveScope(undefined);
      setItems([]);
      setMore(false);
      setError((failure as Error).message);
    } finally {setLoading(false);}
  }
  const scopeMatches = activeScope && queryPath(activeScope) === queryPath({...draft, tenant_id: draft.tenant_id.trim(), policy_ref: draft.policy_ref.trim()});
  const current = items[0];
  const publication = draft.channel === "publication" || draft.channel === "delivery";
  function selectChannel(channel: string) {
    const scene = channel === "publication" ? "public_work" : channel === "delivery" ? "external_delivery" : "private_chat";
    setDraft({...draft, channel, scene, direction: scene === "private_chat" ? draft.direction : "output"});
  }
  function saved(result: Row[], message: string) {
    const merged = [...result, ...items.filter(item => !result.some(row => row.revision === item.revision))]
      .sort((a, b) => Number(b.revision) - Number(a.revision));
    if (merged.length > 100) setMore(true);
    setItems(merged.slice(0, 100));
    setEditing(undefined);
    setNotice(message);
  }
  return <ListPanel label="实时防护策略">
    <h2 className="font-semibold">实时防护策略</h2>
    <form className="flex flex-wrap items-end gap-3" onSubmit={load}>
      <label className="grid gap-1 text-sm">租户 ID<Input value={draft.tenant_id} maxLength={160} onChange={event => setDraft({...draft, tenant_id: event.target.value})} /></label>
      <label className="grid gap-1 text-sm">策略标识<Input value={draft.policy_ref} maxLength={100} onChange={event => setDraft({...draft, policy_ref: event.target.value})} /></label>
      <label className="grid gap-1 text-sm">渠道<SelectControl aria-label="渠道" value={draft.channel} onValueChange={selectChannel}>{options(channels)}</SelectControl></label>
      <label className="grid gap-1 text-sm">场景<Input aria-label="场景" readOnly value={scenes[draft.scene as keyof typeof scenes]} /></label>
      <label className="grid gap-1 text-sm">方向<SelectControl aria-label="方向" value={draft.direction} disabled={publication}
        onValueChange={direction => setDraft({...draft, direction})}>{options(publication ? {output: directions.output} : directions)}</SelectControl></label>
      <Button type="submit" variant="outline" disabled={loading || !draft.tenant_id.trim() || !draft.policy_ref.trim()}>{loading ? "查询中…" : "查询策略"}</Button>
      {scopeMatches && <Button type="button" disabled={loading} onClick={() => setEditing({})}>{current ? "编辑策略" : "新增策略"}</Button>}
    </form>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {scopeMatches && !items.length && <p className="text-sm text-muted-foreground">此范围还没有单独配置的策略版本。</p>}
    {scopeMatches && more && <ListTruncatedNotice shown={items.length} noun="策略版本" />}
    {scopeMatches && !!items.length && <Table aria-label="防护策略版本"><TableHeader><TableRow>{["版本", "模式", "超时", "每分钟请求数", "变更人", "原因", "变更时间", "操作"].map(label => <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader><TableBody>
      {items.map((row, index) => <TableRow key={str(row.revision)}>
        <TableCell>{str(row.revision)}{index === 0 && "（当前）"}</TableCell><TableCell>{modes[str(row.mode) as keyof typeof modes] ?? "未知"}</TableCell>
        <TableCell>{str(row.timeout_ms)} 毫秒</TableCell><TableCell>{str(row.requests_per_minute)}</TableCell>
        <TableCell>{str(row.actor_id)}</TableCell><TableCell className="max-w-64 whitespace-normal break-words">{str(row.reason)}{row.rollback_revision != null && `（回退至第 ${str(row.rollback_revision)} 版）`}</TableCell>
        <TableCell>{date(str(row.changed_at))}</TableCell><TableCell>{index !== 0 && <Button type="button" size="sm" variant="outline" aria-label={`回退到第 ${str(row.revision)} 版`} onClick={() => setEditing({rollback: row})}>回退</Button>}</TableCell>
      </TableRow>)}
    </TableBody></Table>}
    {editing && activeScope && <PolicyDialog token={token} scope={activeScope} current={current} rollback={editing.rollback} close={() => setEditing(undefined)} update={saved} />}
  </ListPanel>;
}

export function AuditGuardrailSettings() {
  const {token, target, profile} = useAdmin();
  return target.version === "v1" && profile.role === "superadmin" ? <PolicyPanel token={token} /> : null;
}
