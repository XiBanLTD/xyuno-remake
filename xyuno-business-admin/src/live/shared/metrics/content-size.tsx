import { TableText } from "@/components/ui/table";
import { object } from "../../infra/api";

export function formatBytes(value: unknown): string {
  if (value == null || !/^\d+$/.test(String(value))) return "—";
  const bytes = BigInt(String(value));
  let divisor = 1n;
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let unit = 0;
  while (unit < units.length - 1 && bytes >= divisor * 1024n) { divisor *= 1024n; unit++; }
  const hundredths = (bytes * 100n + divisor / 2n) / divisor;
  const fraction = String(hundredths % 100n).padStart(2, "0").replace(/0+$/, "");
  return String(hundredths / 100n) + (fraction ? "." + fraction : "") + " " + units[unit];
}

export function ContentSize({ value, detail = false }: { value: unknown; detail?: boolean }) {
  const size = object(value);
  if (size.total_known_bytes == null) return <span>待统计</span>;
  const partial = size.completeness === "partial";
  const source = size.source === "publication" ? "当前发布版本" : "审核快照";
  const total = <span title={String(size.total_known_bytes) + " 已知字节"}>{partial && "≥ "}{formatBytes(size.total_known_bytes)}</span>;
  const breakdown = `正文 ${formatBytes(size.structured_bytes)} · ${partial ? "已知附件" : "附件"} ${formatBytes(size.referenced_asset_bytes)} / ${String(size.distinct_asset_count)} 个`;
  const unknown = partial ? String(size.unknown_asset_count) + " 个附件大小未知" : "";
  if (!detail) return <TableText className="tabular-nums">{total} · {breakdown}{unknown && " · " + unknown}</TableText>;
  return <div className="grid gap-1 text-sm tabular-nums">
    {total}
    <span className="text-xs text-muted-foreground">{breakdown}</span>
    {unknown && <span className="text-xs text-muted-foreground">{unknown}</span>}
    <span className="text-xs text-muted-foreground">{source} v{String(size.source_revision)} · {new Date(String(size.measured_at)).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"})}（北京时间）</span>
  </div>;
}
