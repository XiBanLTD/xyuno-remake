import { useEffect, useMemo, useRef, useState } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ApiError, type AdminClient } from "./client";
import { StepFlow, type FlowStep } from "./onboarding-steps";
import { root } from "./model";
export type AuthorizationApi = { id: string; direction: string; module: string; name: string; methods: string[]; path: string };
export type DirectionAuthorization = {
  direction: string; name: string; configured: boolean; state: "default" | "pending" | "applied"; revision: number;
  allowed: string[]; updated_by: string | null; updated_at: string | null; connected: boolean;
};
export type AuthorizationPayload = { environment: string; local_direct_sync?: boolean; local_direct_sync_status?: "synced" | "failed"; catalog: AuthorizationApi[]; directions: Record<string, DirectionAuthorization> };
const authorizationPath = root + "/authorization";
const clientsPath = root + "/clients";
const directionOrder = ["business-to-client", "client-to-business"];
const stateText = {
  default: "此方向尚未配置授权，当前放行全部已登记的 API。保存后按所选清单生效。",
  pending: "授权已保存，尚未在节点上生效。保存并生效会重新测试并启用。",
  applied: "授权已在节点上生效。",
} as const;
/** all selected, some selected (shown as a dash), none selected. */
export function triState(ids: string[], selected: ReadonlySet<string>): true | "indeterminate" | false {
  const count = ids.filter(id => selected.has(id)).length;
  return count === 0 ? false : count === ids.length ? true : "indeterminate";
}
const same = (a: ReadonlySet<string>, b: readonly string[]) => a.size === b.length && b.every(id => a.has(id));
type Stage = "save" | "test" | "activate" | "done";
type Progress = { stage: Stage; failed?: boolean; message: string } | undefined;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/**
 * Chooses which APIs may cross the communication nodes. The choice applies to every Client of the environment:
 * saving records it, then the Client's configuration is tested and activated so both nodes enforce it.
 */
export function AuthorizationDialog({ client, clientId, address, onClose, onApplied, pollMs = 2000 }: {
  client: AdminClient; clientId: string; address: string; onClose: () => void; onApplied: () => void; pollMs?: number;
}) {
  const [payload, setPayload] = useState<AuthorizationPayload>();
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<Record<string, Set<string>>>({});
  const [direction, setDirection] = useState(directionOrder[0]!);
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<Progress>();
  const [reload, setReload] = useState(0);
  const running = useRef(false);
  useEffect(() => {
    let active = true;
    client.request<AuthorizationPayload>(authorizationPath).then(
      next => {
        if (!active) return;
        setPayload(next); setError("");
        setSelection(Object.fromEntries(Object.entries(next.directions).map(([key, value]) => [key, new Set(value.allowed)])));
      },
      (reason: Error) => { if (active) setError(reason.message); },
    );
    return () => { active = false; };
  }, [client, reload]);
  const catalog = useMemo(() => (payload?.catalog ?? []).filter(api => api.direction === direction), [payload, direction]);
  const text = query.trim().toLowerCase();
  const visible = catalog.filter(api => !text || [api.name, api.path, api.id, api.module].some(value => value.toLowerCase().includes(text)));
  const modules = useMemo(() => {
    const groups = new Map<string, AuthorizationApi[]>();
    for (const api of visible) groups.set(api.module, [...(groups.get(api.module) ?? []), api]);
    return [...groups];
  }, [visible]);
  const chosen = selection[direction] ?? new Set<string>();
  const changed = directionOrder.filter(key => payload?.directions[key] && !same(selection[key] ?? new Set(), payload.directions[key].allowed));
  const localDirect = payload?.local_direct_sync === true;
  const pending = !localDirect && directionOrder.some(key => payload?.directions[key]?.state === "pending");
  const busy = !!progress && !progress.failed && progress.stage !== "done";
  function set(ids: string[], on: boolean) {
    setSelection(previous => {
      const next = new Set(previous[direction] ?? []);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return { ...previous, [direction]: next };
    });
  }
  const toggle = (ids: string[]) => set(ids, triState(ids, chosen) !== true);
  async function waitFor(done: (status: string) => "yes" | "no" | "failed", limitMs: number) {
    const deadline = Date.now() + limitMs;
    for (;;) {
      const current = await client.request<{ status: string }>(clientsPath + "/" + encodeURIComponent(clientId));
      const result = done(current.status);
      if (result !== "no") return result === "yes" ? current.status : undefined;
      if (Date.now() > deadline) return undefined;
      await sleep(pollMs);
    }
  }
  async function apply() {
    if (running.current || !payload) return;
    running.current = true;
    try {
      setProgress({ stage: "save", message: "正在保存授权…" });
      for (const key of changed) {
        try {
          await client.request(authorizationPath + "/" + key, { apis: [...(selection[key] ?? [])], revision: payload.directions[key]!.revision });
        } catch (reason) {
          if (reason instanceof ApiError && reason.status === 409) {
            setReload(value => value + 1);
            setProgress({ stage: "save", failed: true, message: "授权已被其他管理员修改，已重新读取最新内容，请确认后再保存。" });
          } else setProgress({ stage: "save", failed: true, message: reason instanceof ApiError && reason.uncertain
            ? "保存结果尚未确认，请重新读取后核对。" : (reason as Error).message });
          if (reason instanceof ApiError && reason.uncertain) setReload(value => value + 1);
          return;
        }
      }
      if (localDirect) {
        const current = await client.request<AuthorizationPayload>(authorizationPath);
        if (current.local_direct_sync !== true || current.local_direct_sync_status !== "synced" || changed.some(key => !same(selection[key] ?? new Set(), current.directions[key]!.allowed))) {
          setProgress({ stage: "save", failed: true, message: "保存结果尚未确认，请重新读取后核对。" });
          setReload(value => value + 1);
          return;
        }
        setPayload(current);
        setSelection(Object.fromEntries(Object.entries(current.directions).map(([key, value]) => [key, new Set(value.allowed)])));
        setProgress({ stage: "done", message: "本机直连授权快照已同步。正式节点仍按原测试与启用流程生效。" });
        onApplied();
        return;
      }
      setProgress({ stage: "test", message: "授权已保存，正在测试节点通信…" });
      const tested = await client.request<{ status: string; readiness_error?: string }>(clientsPath + "/" + encodeURIComponent(clientId) + "/tests", {}, undefined, { idempotency: crypto.randomUUID() });
      if (tested.readiness_error) {
        setReload(value => value + 1);
        setProgress({ stage: "test", failed: true, message: "授权已保存，尚未生效：" + tested.readiness_error + "完成接入后在“接入配置 → 测试与启用”中测试并启用。" });
        return;
      }
      const passed = await waitFor(status => status === "tested" ? "yes" : ["testing", "diagnosed", "draft"].includes(status) ? "no" : "failed", 60000);
      if (!passed) {
        setReload(value => value + 1);
        setProgress({ stage: "test", failed: true, message: "授权已保存，但节点通信测试未通过或尚未完成。请在“接入配置 → 测试与启用”中核实后再启用。" });
        return;
      }
      setProgress({ stage: "activate", message: "测试通过，正在启用到节点…" });
      await client.request(clientsPath + "/" + encodeURIComponent(clientId) + "/activations", {}, undefined, { idempotency: crypto.randomUUID() });
      const active = await waitFor(status => status === "converged" ? "yes" : ["activating", "tested"].includes(status) ? "no" : "failed", 90000);
      setReload(value => value + 1);
      if (!active) { setProgress({ stage: "activate", failed: true, message: "授权已保存并测试通过，但启用结果尚未确认。请在“接入配置”中核实原操作。" }); return; }
      setProgress({ stage: "done", message: "授权已在节点上生效。" });
      onApplied();
    } catch (reason) {
      setReload(value => value + 1);
      setProgress(previous => ({ stage: previous?.stage ?? "save", failed: true, message: reason instanceof ApiError && reason.uncertain
        ? localDirect ? "本机授权保存结果尚未确认，请重新读取后核对。" : "结果尚未确认，请在“接入配置 → 测试与启用”中核实原操作。" : (reason as Error).message }));
    } finally { running.current = false; }
  }
  const steps: FlowStep[] | undefined = progress && (localDirect ? ["save", "done"] as const : ["save", "test", "activate", "done"] as const).map((stage, index, all) => {
    const at = (all as readonly Stage[]).indexOf(progress.stage);
    return { id: stage, title: { save: "保存授权", test: "测试节点", activate: "启用", done: localDirect ? "同步完成" : "已生效" }[stage],
      complete: index < at || (stage === "done" && progress.stage === "done"), failed: !!progress.failed && stage === progress.stage };
  });
  const dirty = changed.length > 0;
  const info = payload?.directions[direction];
  return <GuardedDialog wide scrollBody title={address + " 授权"} description="选择允许通过服务间通信互相调用的 API，未勾选的 API 会被通信节点拒绝。" dirty={dirty} busy={busy} onClose={onClose}
    footer={<Button disabled={busy || !payload || (!dirty && !pending)} onClick={() => void apply()}>{busy ? localDirect ? "正在同步…" : "正在生效…" : localDirect ? "保存并同步到本机直连" : "保存并生效"}</Button>}>
    {!payload ? error ? <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-sm text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={() => setReload(value => value + 1)}>重新读取</Button>
      </div> : <p role="status" className="text-sm text-muted-foreground">正在读取授权…</p>
    : <div className="grid gap-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="授权方向">
        {directionOrder.map(key => <Button key={key} type="button" size="sm" variant={key === direction ? "default" : "outline"} aria-pressed={key === direction}
          disabled={busy} onClick={() => setDirection(key)}>{payload.directions[key]?.name}{changed.includes(key) ? " ·已修改" : ""}</Button>)}
      </div>
      {info && <p className="text-sm text-muted-foreground">{localDirect
        ? "当前为本机直连授权，保存后同步至本机授权快照，由已启用直连授权的接收服务读取。正式节点仍按原测试与启用流程生效。"
        : <>授权对本环境所有 Client 生效。{info.connected ? stateText[info.state]
          : "此方向尚未建立通信配置，保存后将在下一次“测试与启用”时生效。"}</>}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm font-medium">
          <Checkbox aria-label="授权全部 API" checked={triState(visible.map(api => api.id), chosen)} disabled={busy || !visible.length}
            onCheckedChange={() => toggle(visible.map(api => api.id))} />
          全选
        </label>
        <span className="text-sm text-muted-foreground tabular-nums">已授权 {catalog.filter(api => chosen.has(api.id)).length} / {catalog.length}</span>
        <Input className="ms-auto h-8 w-56 min-w-0 max-w-full" type="search" aria-label="搜索 API" placeholder="搜索功能或地址" value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <div className="grid max-h-[50dvh] gap-2 overflow-y-auto pe-1" aria-label="API 清单">
        {!modules.length && <p className="py-4 text-sm text-muted-foreground">没有符合条件的 API。</p>}
        {modules.map(([module, apis]) => {
          const ids = apis.map(api => api.id), open = !!text || !closed.has(module);
          return <section key={module} className="rounded-lg border" aria-label={module}>
            <header className="flex items-center gap-2 px-3 py-2">
              <Checkbox aria-label={"授权模块 " + module} checked={triState(ids, chosen)} disabled={busy} onCheckedChange={() => toggle(ids)} />
              <button type="button" className="flex min-w-0 flex-1 items-center justify-between gap-2 text-start" aria-expanded={open}
                onClick={() => setClosed(previous => { const next = new Set(previous); next.has(module) ? next.delete(module) : next.add(module); return next; })}>
                <span className="font-medium">{module}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{ids.filter(id => chosen.has(id)).length} / {ids.length}{open ? " ▾" : " ▸"}</span>
              </button>
            </header>
            {open && <ul className="divide-y border-t">{apis.map(api => <li key={api.id}>
              <label className="flex cursor-pointer items-start gap-2 px-3 py-2 hover:bg-muted/50">
                <Checkbox className="mt-0.5" aria-label={"授权 " + api.name} checked={chosen.has(api.id)} disabled={busy} onCheckedChange={() => toggle([api.id])} />
                <span className="grid min-w-0 gap-0.5">
                  <span className="text-sm">{api.name}</span>
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="font-mono">{api.methods.join(" / ")}</span>
                    <span className="min-w-0 break-all font-mono">{api.path.replace("/internal/v1/business-admin", "").replace("/internal/v1", "")}</span>
                  </span>
                </span>
              </label>
            </li>)}</ul>}
          </section>;
        })}
      </div>
      {steps && <div className="grid gap-2" aria-live="polite">
        <StepFlow label="授权生效步骤" steps={steps} current={progress!.failed ? progress!.stage : steps.find(step => !step.complete)?.id} />
        <p role={progress!.failed ? "alert" : "status"} className={"text-sm " + (progress!.failed ? "text-destructive" : "text-muted-foreground")}>{progress!.message}</p>
      </div>}
    </div>}
  </GuardedDialog>;
}
