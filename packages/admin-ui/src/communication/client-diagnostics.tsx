import { Table } from "./views";
import { time } from "./model";

export type DiagnosticLayer = { status: "passed" | "failed" | "unavailable" | "skipped"; code: string; message: string; duration_ms?: number };
export type Diagnostic = { id: string; created_at: string; error?: string; layers?: Record<"icmp" | "tcp" | "tls" | "application", DiagnosticLayer> };
const states = { passed: "通过", failed: "失败", unavailable: "不可用", skipped: "未执行" };
export function ClientDiagnostics({ diagnostic }: { diagnostic?: Diagnostic }) {
  if (!diagnostic) return <p className="text-sm text-muted-foreground">尚未检测。</p>;
  if (!diagnostic.layers) return <p role="alert" className="text-sm text-destructive">{diagnostic.error || "检测结果尚未确认，请核实原请求。"}</p>;
  const layers = diagnostic.layers;
  return <section className="grid gap-3" aria-label="连通检测结果">
    <p className="text-sm text-muted-foreground">检测时间：{time(diagnostic.created_at)}</p>
    <Table headers={["检查", "结果", "原因", "耗时"]} rows={([
      ["icmp", "Ping"], ["tcp", "TCP 端口"], ["tls", "TLS 连接"], ["application", "应用响应"],
    ] as const).map(([key, title]) => { const layer = layers[key]; return [title, states[layer.status], layer.message, layer.duration_ms == null ? "—" : `${layer.duration_ms} ms`]; })} empty="尚无检测结果" />
  </section>;
}
