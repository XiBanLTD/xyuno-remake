import { adminRequest, apiPath, decimal, decimalUnits, download, rows, str, type Row } from "../../infra/api";
import type { AdminTarget } from "../../infra/target";
import { createFormSpec, field, type FormSpec } from "../../shared/forms/model";

export const cdkPath = "product/cdk";
export const cdkStatus: Record<string, string> = {
  active: "可兑换", expired: "已过期", exhausted: "已用尽", revoked: "已作废",
};

export const emptyFilters = { status: "", batch_id: "", created_from: "", created_to: "", expires_from: "", expires_to: "" };
export type Filters = typeof emptyFilters;
export const dateLabels = {
  created_from: "生成起始日", created_to: "生成截止日", expires_from: "到期起始日", expires_to: "到期截止日",
};

export function filterParams(filters: Filters) {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.batch_id.trim()) params.set("batch_id", filters.batch_id.trim());
  for (const key of Object.keys(dateLabels) as (keyof typeof dateLabels)[]) {
    if (!filters[key]) continue;
    const date = new Date(filters[key] + "T00:00:00+08:00");
    if (key.endsWith("_to")) date.setTime(date.getTime() + 86400000);
    params.set(key, date.toISOString());
  }
  return params;
}

export function generationSpec(batch: boolean): FormSpec {
  const title = batch ? "批量生成兑换码" : "生成兑换码";
  return {
    ...createFormSpec("cdk", title, {}),
    fields: [
      field("amount", "每码兑换积分", "text", undefined, true),
      field("max_uses", "每码可兑换次数", "number", undefined, true),
      field("expires_at", "到期时间（北京时间）", "datetime-local"),
      ...(batch ? [field("quantity", "生成数量（1–100）", "number", undefined, true)] : []),
    ],
    initial: { amount: "100", max_uses: "1", expires_at: "", ...(batch ? { quantity: "10" } : {}) },
    body: value => ({
      amount: decimalUnits(value.amount),
      max_uses: Number(value.max_uses),
      ...(value.expires_at ? { expires_at: new Date(value.expires_at + ":00+08:00").toISOString() } : {}),
      ...(batch ? { quantity: Number(value.quantity) } : {}),
    }),
    validate: body => {
      if (Number(body.amount) <= 0 || Number(body.amount) > 1_000_000_000_000)
        throw new Error("每码兑换积分须大于 0，且最多为 1,000,000 积分。");
      if (!Number.isInteger(body.max_uses) || Number(body.max_uses) < 1 || Number(body.max_uses) > 10000)
        throw new Error("每码可兑换次数须为 1–10000 的整数。");
      if (body.expires_at && Date.parse(str(body.expires_at)) <= Date.now())
        throw new Error("到期时间必须在未来。");
      if (batch && (!Number.isInteger(body.quantity) || Number(body.quantity) < 1 || Number(body.quantity) > 100))
        throw new Error("生成数量须为 1–100 的整数。");
    },
  };
}

export function revokeSpec(row: Row): FormSpec {
  return {
    ...createFormSpec("cdk", "作废兑换码", row),
    path: cdkPath + "/" + encodeURIComponent(str(row.id)) + "/revoke",
    description: `确认作废兑换码标识 ${str(row.id)}？作废后无法再次兑换，已领取的积分保留。`,
    destructive: true,
    submitLabel: "确认作废",
  };
}

export const points = (value: unknown) => value == null ? "—" : decimal(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
const cdkDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Shanghai" });
export const displayTime = (value: unknown) => value ? cdkDate.format(new Date(str(value))) : "—";

const exportColumns: [string, (row: Row) => string][] = [
  ["兑换码标识", row => str(row.id)],
  ["租户", row => str(row.tenant_id)],
  ["生成时间", row => str(row.created_at)],
  ["每码兑换积分", row => points(row.amount)],
  ["已兑换次数", row => str(row.uses)],
  ["可兑换次数", row => str(row.max_uses)],
  ["到期时间", row => str(row.expires_at)],
  ["状态", row => cdkStatus[str(row.status)] || str(row.status)],
  ["操作人", row => str(row.created_by)],
  ["批次", row => str(row.batch_id)],
  ["作废时间", row => str(row.revoked_at)],
  ["作废人", row => str(row.revoked_by)],
];
const csvCell = (value: string) => `"${(/^[\t\r\n]|^\s*[=+@-]/.test(value) ? "'" : "") + value.replaceAll('"', '""')}"`;

export function downloadGeneratedCodes(items: Row[]) {
  const lines = [["兑换码标识", "兑换码"], ...items.map(item => [str(item.id), str(item.code)])];
  download("本次生成兑换码.csv", "\uFEFF" + lines.map(line => line.map(csvCell).join(",")).join("\r\n") + "\r\n", "text/csv;charset=utf-8");
}

export async function exportCodes(token: string, target: AdminTarget, filters: Filters, signal: AbortSignal) {
  const params = filterParams(filters);
  params.set("limit", "100");
  const lines = [exportColumns.map(([title]) => csvCell(title)).join(",")];
  const cursors = new Set<string>();
  for (;;) {
    const result = await adminRequest(token, apiPath(cdkPath + "/export", params), "GET", undefined, undefined, target, signal);
    if (!Array.isArray(result.items)) throw new Error("无法读取兑换码导出记录。");
    for (const row of rows(result.items)) lines.push(exportColumns.map(([, read]) => csvCell(read(row))).join(","));
    const cursor = str(result.next_cursor);
    if (!cursor) break;
    if (cursors.has(cursor)) throw new Error("无法继续读取兑换码导出记录，请重试。");
    cursors.add(cursor);
    params.set("cursor", cursor);
  }
  if (!signal.aborted) download("兑换码记录.csv", "\uFEFF" + lines.join("\r\n") + "\r\n", "text/csv;charset=utf-8");
}
