import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ListFooter } from "../list-layout";
import { adminRequest, ApiError, str, type Row } from "../api";
import { useAdmin } from "../session";

export const sourceNames: Record<string, string> = { generation: "生成内容审核", publication: "作品发布审核", report: "举报处理" };
export { actionNames, conclusionNames } from "./labels";
export const stateNames: Record<string, string> = {
  unconfigured: "待配置流程", available: "待领取", assigned: "待审核", executing: "执行中", unknown: "结果待核实",
  failed: "执行失败", completed: "已完成", superseded: "已失效", insufficient: "材料不足",
};
const finalConflicts = new Set(["revision_conflict", "idempotency_conflict", "workflow_exists", "workflow_inactive",
  "order_unavailable", "invalid_state", "case_superseded"]);
export const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
export const canonicalSet = (values: string[]) => [...new Set(values)].sort();
export const date = (value: unknown) => value ? new Date(str(value)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "—";
export const selectClass = "h-9 rounded-md border bg-background px-2 text-sm disabled:opacity-50";

export function useResource(path: string) {
  const { token } = useAdmin();
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ path: string; version: number; page?: Row; error?: string }>();
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    let active = true;
    adminRequest(token, path).then(page => { if (active) setResult({ path, version, page }); },
      (e: Error) => { if (active) setResult({ path, version, error: e.message }); });
    return () => { active = false; };
  }, [token, path, version]);
  const current = result?.path === path && result.version === version ? result : undefined;
  return { page: current?.page, error: current?.error, refresh };
}

type Command = { path: string; body: Row; key: string };
export function useCommand(onSuccess: (result: Row) => void) {
  const { token } = useAdmin();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Command>();
  const [error, setError] = useState("");
  const active = useRef(false);
  async function run(command: Command) {
    if (active.current) return;
    active.current = true; setBusy(true); setError("");
    try {
      const result = await adminRequest(token, command.path, "POST", command.body, command.key);
      setPending(undefined); onSuccess(result);
    } catch (cause) {
      const err = cause as ApiError;
      // A stale revision or rejected claim has a known outcome. Retain the request identity for ambiguous conflicts.
      const inDoubt = err.uncertain && !(err.status === 409 && finalConflicts.has(err.code));
      setPending(inDoubt ? command : undefined);
      setError(err.message);
    } finally { active.current = false; setBusy(false); }
  }
  return { busy, uncertain: !!pending, locked: busy || !!pending, error,
    submit: (path: string, body: Row) => { if (!pending) void run({ path, body, key: crypto.randomUUID() }); },
    retry: () => { if (pending) void run(pending); } };
}
export function WriteFeedback({ command }: { command: ReturnType<typeof useCommand> }) {
  return <>{command.error && <p role="alert" className="text-sm text-destructive">{command.error}</p>}
    {command.uncertain && <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
      <span>未收到确定结果。核实将沿用原请求。</span><Button variant="outline" disabled={command.busy} onClick={command.retry}>核实同一请求</Button>
    </div>}</>;
}
export function ReadFeedback({ error, refresh }: { error?: string; refresh: () => void }) {
  return error ? <div role="alert" className="flex items-center gap-3 text-sm text-destructive">{error}<Button variant="outline" onClick={refresh}>重新读取</Button></div>
    : <p role="status" className="text-sm text-muted-foreground">读取中…</p>;
}
export function Paging({ count, cursors, next, set }: { count: number; cursors: string[]; next: unknown; set: (pages: string[]) => void }) {
  return <ListFooter summary={'本页 ' + count + ' 项'}>{(cursors.length > 1 || !!next) && <>
    <Button variant="outline" disabled={cursors.length < 2} onClick={() => set(cursors.slice(0, -1))}>上一页</Button>
    <Button variant="outline" disabled={!next} onClick={() => set([...cursors, str(next)])}>下一页</Button>
  </>}</ListFooter>;
}
