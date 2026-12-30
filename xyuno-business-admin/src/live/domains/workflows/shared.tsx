import { RequestNotification } from "../../shared/lists/request-notification";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useResourceRead } from "../../infra/resource";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { adminRequest, ApiError, str, type Row } from "../../infra/api";
import { getActiveTarget, getTargetEpoch, useAdminTarget, type AdminTarget } from "../../infra/target";
import { useAdmin } from "../../auth/session";

export const sourceNames: Record<string, string> = { generation: "生成内容审核", publication: "作品发布审核", creator: "创作者申请", report: "举报处理", support: "客服工单审核", credit_grant: "积分发放申请", payment_review: "支付核对", notice_grant: "通知发奖", creator_settlement: "创作者结算" };
export const domainNames: Record<string, string> = { review: "内容审核", creator: "创作者申请", report: "举报处理", support: "客服工单审核", credit_grant: "积分发放申请", payment_review: "支付核对", notice_grant: "通知发奖", creator_settlement: "创作者结算" };
export function sourceMatchesDomain(source: string, domain: string) {
  return !domain || (domain === "review" ? source === "generation" || source === "publication" : source === domain);
}
export { actionNames, conclusionNames } from "./labels";
export const stateNames: Record<string, string> = {
  unconfigured: "待配置流程", available: "待领取", assigned: "待审核", executing: "执行中", unknown: "结果待核实",
  failed: "执行失败", completed: "已完成", superseded: "已失效", insufficient: "材料不足",
};
const finalConflicts = new Set(["revision_conflict", "idempotency_conflict", "workflow_exists", "workflow_inactive",
  "order_unavailable", "invalid_state", "case_superseded", "ticket_closed"]);
export const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
export const canonicalSet = (values: string[]) => [...new Set(values)].sort();
export const date = (value: unknown) => value ? new Date(str(value)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "—";
export const selectClass = "h-9 rounded-md border bg-background px-2 text-sm disabled:opacity-50";

export function useResource(path: string, snapshot = false) {
  const {data: page, error, refresh, replace, loading} = useResourceRead(path, snapshot);
  return {page, error, refresh, replace, loading};
}

type Command = { path: string; body: Row; key: string; target: AdminTarget; epoch: number; token: string; source?: string };
export function useCommand(onSuccess: (result: Row) => void, recoverySource?: string) {
  const currentTarget = useAdminTarget();
  const { token } = useAdmin();
  const origin = useRef({ target: getActiveTarget(), epoch: getTargetEpoch(), token }).current;
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Command>();
  const [error, setError] = useState("");
  const active = useRef(false);
  const mounted = useRef(true);
  const latest = useRef({ token, onSuccess, recoverySource }); latest.current = { token, onSuccess, recoverySource };
  const [recovery, setRecovery] = useState<Command>();
  const lookupVersion = useRef(0);
  const lookupAbort = useRef<AbortController | undefined>(undefined);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; lookupVersion.current++; lookupAbort.current?.abort(); }; }, []);
  const valid = (command: Command) => mounted.current && command.epoch === getTargetEpoch()
    && command.target.id === getActiveTarget().id && command.token === latest.current.token && command.source === latest.current.recoverySource;
  async function lookup(command: Command, finalAttempt = false) {
    if (active.current) return;
    if (!valid(command)) {
      if (mounted.current) setError("当前管理目标或会话已切换，请重新打开原工单后核实。");
      return;
    }
    const generation = ++lookupVersion.current;
    const controller = new AbortController(); lookupAbort.current = controller;
    active.current = true; setBusy(true); setError("");
    try {
      const operation = command.path.split("/").at(-1);
      const path = command.path.replace(/\/(decide|reconcile|claim|assign|check)$/, "/receipt");
      const result = await adminRequest(command.token, path, "POST", {
        lookup_only: true, source: command.source, operation, original_body: command.body,
      }, command.key, command.target, controller.signal);
      if (!valid(command) || generation !== lookupVersion.current) return;
      if (result.lookup_matched !== true || result.source !== command.source || result.id !== command.path.split("/").at(-2)) throw new Error("尚未核实原请求回执，请继续核实；不会自动重新提交。");
      setPending(undefined);
      if (!["unknown", "executing"].includes(str(result.state))) setRecovery(undefined);
      await latest.current.onSuccess(result);
      if (finalAttempt && ["unknown", "executing"].includes(str(result.state))) setError("自动核实已结束，执行结果仍待确认。请稍后手动核实原请求。");
    } catch (cause) {
      if (valid(command) && generation === lookupVersion.current) setError((cause as Error).message);
    } finally {
      active.current = false;
      if (valid(command)) setBusy(false);
    }
  }
  useEffect(() => {
    if (!recovery) return;
    let cancelled = false;
    const timers = [2000, 5000, 10000].map(delay => setTimeout(() => {
      if (!cancelled && valid(recovery)) void lookup(recovery, delay === 10000);
    }, delay));
    return () => { cancelled = true; timers.forEach(clearTimeout); lookupVersion.current++; lookupAbort.current?.abort(); };
  }, [recovery, token, recoverySource, currentTarget]);
  async function run(command: Command) {
    if (active.current) return;
    if (command.epoch !== getTargetEpoch() || command.target.id !== getActiveTarget().id || command.token !== token) {
      setError("当前管理目标或会话已切换，请重新打开原工单后核实。"); return;
    }
    active.current = true; setBusy(true); setError("");
    try {
      const result = await adminRequest(command.token, command.path, "POST", command.body, command.key, command.target);
      if (!valid(command)) return;
      setPending(undefined);
      if (command.target.version === "v0" && recoverySource && ["unknown", "executing"].includes(str(result.state))) setRecovery(command);
      await onSuccess(result);
    } catch (cause) {
      const err = cause as ApiError;
      // A stale revision or rejected claim has a known outcome. Retain the request identity for ambiguous conflicts.
      const inDoubt = err.uncertain && !(err.status === 409 && finalConflicts.has(err.code));
      if (!valid(command)) return;
      setPending(inDoubt ? command : undefined);
      if (inDoubt && command.target.version === "v0" && recoverySource) setRecovery(command);
      setError(err.message);
    } finally { active.current = false; if (valid(command)) setBusy(false); }
  }
  return { busy, uncertain: !!pending, locked: busy || !!pending, error,
    submit: (path: string, body: Row) => { if (!pending) void run({ path, body, key: crypto.randomUUID(), ...origin, source: recoverySource }); },
    lookup: recovery ? () => void lookup(recovery) : undefined,
    retry: () => { if (pending) { if (recovery) void lookup(pending); else void run(pending); } } };
}
export function WriteFeedback({ command }: { command: ReturnType<typeof useCommand> }) {
  return <><RequestNotification message={command.error}/>
    {command.uncertain && <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
      <span>未收到确定结果。核实将沿用原请求。</span><Button variant="outline" disabled={command.busy} onClick={command.retry}>核实同一请求</Button>
    </div>}</>;
}
export function ReadFeedback({ error, refresh }: { error?: string; refresh: () => void }) {
  return error ? <RequestNotification message={error} onRetry={refresh}/>
    : <p role="status" className="text-sm text-muted-foreground empty:hidden"><DeferredLoading>读取中…</DeferredLoading></p>;
}
