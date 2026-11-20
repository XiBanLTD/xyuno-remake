import { Badge as StatusBadge } from "@/components/shared/ui";
import { MetricLabel } from "./metric-help";
import { useEffect, useState, type ReactNode } from "react";
import { adminRequest, decimal, object, str, type Row } from "./api";
import { useAdmin } from "./session";

export const channels: Record<string, string> = {
  qwen: "阿里云百炼",
  deepseek: "DeepSeek 官方",
  lingxin: "阿里灵芯",
  unknown: "渠道未记录",
};
export const modes: Record<string, string> = {
  per_success: "按成功次数",
  tokens: "按 Token",
  characters: "按字符",
  free: "免费",
};
export const states: Record<string, string> = {
  reserved: "已预留",
  settled: "已结算",
  released: "已释放",
  pending_usage: "待补用量",
  pending_reconcile: "结果待核对",
};
export const channelName = (channel: unknown) => channels[str(channel)] || channels.unknown;
export const credits = (value: unknown) =>
  value == null ? "—" : decimal(value).replace(/\.?0+$/, "") || "0";
export function priceText(price: Row) {
  switch (price.mode) {
    case "free":
      return "免费";
    case "per_success":
      return credits(price.unit_price) + " 积分 / 次";
    case "tokens":
    case "characters": {
      const unit = price.mode === "tokens" ? "千 Token" : "千字符";
      return (
        "输入 " + credits(price.input_price) + " · 输出 " + credits(price.output_price) + " 积分 / " + unit
      );
    }
    default:
      return "未记录";
  }
}
export function Status({ value }: { value: unknown }) {
  const key = str(value);
  return <StatusBadge>{states[key] || key || "未记录"}</StatusBadge>;
}
export function Meter({ row }: { row: Row }) {
  const usage = object(row.usage);
  const mode = row.mode ?? object(row.price).mode;
  if (mode === "per_success")
    return (
      <span>
        {row.status === "settled" ? "1 次成功" : row.status === "released" ? "0 次成功" : "成功次数待确认"}
      </span>
    );
  if (mode === "characters")
    return (
      <span>
        入 {str(row.input_characters ?? "—")} · 出 {str(row.output_characters ?? "—")} 字符
      </span>
    );
  if (mode === "tokens" || usage.prompt_tokens != null || usage.completion_tokens != null)
    return (
      <span>
        入 {str(usage.prompt_tokens ?? "—")} · 出 {str(usage.completion_tokens ?? "—")} Token
      </span>
    );
  return <span className="text-muted-foreground">—</span>;
}
export function Facts({ entries }: { entries: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
      {entries.map(([name, value]) => (
        <div key={name} className="min-w-0">
          <dt className="text-xs text-muted-foreground"><MetricLabel label={name} /></dt>
          <dd className="mt-1 break-words text-sm font-medium tabular-nums">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
export function useBillingRead(path: string) {
  const { token } = useAdmin();
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    path: string;
    token: string;
    version: number;
    data?: Row;
    error?: string;
  }>();
  useEffect(() => {
    if (!path) return;
    let active = true;
    adminRequest(token, path)
      .then((data) => {
        if (active) setResult({ path, token, version, data });
      })
      .catch((error) => {
        if (active) setResult({ path, token, version, error: error.message });
      });
    return () => {
      active = false;
    };
  }, [path, token, version]);
  const current =
    result?.path === path && result.token === token && result.version === version ? result : undefined;
  return {
    data: current?.data,
    error: current?.error,
    loading: !!path && !current,
    refresh: () => setVersion((n) => n + 1),
  };
}
