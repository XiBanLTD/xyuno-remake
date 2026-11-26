import { useEffect, useState, type ReactNode } from "react";
import { StepFlow, type FlowStep } from "./onboarding-steps";
import { time } from "./model";
export type DiagnosticLayer = { status: "passed" | "failed" | "unavailable" | "skipped"; code: string; message: string; duration_ms?: number };
export type Diagnostic = { id: string; created_at: string; error?: string; layers?: Record<"icmp" | "tcp" | "tls" | "application", DiagnosticLayer> };
const states = { passed: "通过", failed: "失败", unavailable: "不可用", skipped: "未执行" };
export const diagnosticSteps = [
  ["icmp", "Ping", "检查目标主机能否到达。部分网络禁止 Ping，失败不影响后续步骤。"],
  ["tcp", "TCP 端口", "检查 Client 节点的数据端口是否开放。"],
  ["tls", "TLS 连接", "用登记的证书和 TLS 名称建立加密连接，核对对端证书。"],
  ["application", "应用响应", "确认对端通信节点和应用凭据可用。"],
] as const;
const REVEAL_MS = 300;
const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
/**
 * The server runs the four checks in order and answers once, so the steps are revealed one by one after the
 * answer arrives. This is a presentation of the result, not live progress.
 */
function useReveal(id: string | undefined) {
  const [shown, setShown] = useState<{ id?: string; count: number }>({ count: diagnosticSteps.length });
  useEffect(() => {
    if (!id || reducedMotion()) { setShown({ id, count: diagnosticSteps.length }); return; }
    setShown({ id, count: 0 });
    let count = 0;
    const timer = setInterval(() => {
      count += 1;
      setShown({ id, count });
      if (count >= diagnosticSteps.length) clearInterval(timer);
    }, REVEAL_MS);
    return () => clearInterval(timer);
  }, [id]);
  return shown.id === id ? shown.count : 0;
}
export function ClientDiagnostics({ diagnostic, checking = false }: { diagnostic?: Diagnostic; checking?: boolean }) {
  const revealed = useReveal(checking ? undefined : diagnostic?.layers && diagnostic.id);
  if (checking) return <section className="grid gap-3" aria-label="连通检测结果" aria-busy="true">
    <StepFlow label="连通检测步骤" current="icmp" steps={diagnosticSteps.map(([id, title, description], index) => ({ id, title,
      detail: <StepNote description={description} state={index === 0 ? <span role="status" className="text-primary">检测中…</span> : undefined}/> }))}/>
  </section>;
  if (!diagnostic) return <section className="grid gap-3" aria-label="连通检测结果">
    <StepFlow label="连通检测步骤" steps={diagnosticSteps.map(([id, title, description]) => ({ id, title, detail: <StepNote description={description}/> }))}/>
    <p className="text-sm text-muted-foreground">尚未检测。</p>
  </section>;
  if (!diagnostic.layers) return <p role="alert" className="text-sm text-destructive">{diagnostic.error || "检测结果尚未确认，请核实原请求。"}</p>;
  const layers = diagnostic.layers;
  const steps: FlowStep[] = diagnosticSteps.map(([id, title, description], index) => {
    const layer = layers[id], visible = index < revealed;
    return { id, title, complete: visible && layer.status === "passed", failed: visible && layer.status === "failed",
      detail: <StepNote description={description} state={visible ? <span className={layer.status === "failed" ? "text-destructive" : layer.status === "passed" ? "text-green-700 dark:text-green-400" : "text-muted-foreground"}>
        {states[layer.status]}{layer.duration_ms == null ? "" : ` · ${layer.duration_ms} ms`}</span> : undefined}
        message={visible && layer.status !== "passed" ? layer.message : undefined}/> };
  });
  // The pointer rests on the first revealed step that did not pass, or on the last revealed step.
  const visible = steps.slice(0, revealed);
  const current = (visible.find(step => !step.complete) ?? visible.at(-1))?.id;
  return <section className="grid gap-3" aria-label="连通检测结果">
    <StepFlow label="连通检测步骤" steps={steps} current={current}/>
    <p className="text-sm text-muted-foreground">检测时间：{time(diagnostic.created_at)}</p>
  </section>;
}
function StepNote({ description, state, message }: { description: string; state?: ReactNode; message?: string }) {
  return <span className="grid gap-0.5 px-1 text-xs">
    {state && <span className="font-medium">{state}</span>}
    {message && <span className="break-words text-destructive">{message}</span>}
    <span className="text-muted-foreground">{description}</span>
  </span>;
}
