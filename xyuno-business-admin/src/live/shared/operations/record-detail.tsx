import { getModule } from "@/app/navigation";
import { UserReference } from "../../domains/accounts/user-reference";
import { ReportIdentities } from "./report-identities";
import { legacyDisplayData } from "../../compat/v0/legacy-product";
import { legacyOperationAmounts } from "../../compat/v0/shared-operations";
import { Button } from "@/components/ui/button";
import { download, rows, str, type Row } from "../../infra/api";
import { DataView } from "../data-view";
import { display, label } from "../display";

const detailFields: Record<string, string[]> = {
  creators: ["account_name", "status", "statement", "reason", "reviewed_by", "updated_at", "approved_at"],
  reports: ["target_type", "target_id", "reason", "status", "resolution", "reviewed_by", "approved_at"],
  tickets: ["account_name", "status", "created_at", "updated_at", "approved_at"],
  catalog: ["kind", "enabled", "price", "share_bps", "beneficiary_id", "config"],
  activities: ["enabled", "primary_reward", "secondary_reward", "starts_at", "ends_at", "description"],
  participations: ["activity_id", "account_name", "review_status", "evidence", "review_reason", "reviewed_by"],
  earnings: ["amount", "status", "account_id", "order_id", "available_at", "settled_at"],
  withdrawals: ["amount", "status", "account_id", "mode", "reason", "reviewed_by"],
  cdk: ["amount", "max_uses", "expires_at", "tenant_id", "mode"],
};

const fieldNames: Record<string, string> = {
  description: "活动说明",
  review_reason: "审核说明",
  max_uses: "可兑换次数",
  expires_at: "到期时间",
};

export function OperationsDetail({ module, row, legacy = false }: { module: string; row: Row; legacy?: boolean }) {
  const fields = detailFields[module];
  if (!fields) return <DataView data={row} />;
  const remaining = Object.fromEntries(Object.entries(row).filter(([key]) =>
    !fields.includes(key) && !(module === "tickets" && ["messages", "can_open_work_order", "can_create_work_order",
      "work_order_state", "work_order_conclusion", "work_order_reason"].includes(key))
  ));
  if (module === "tickets" && Array.isArray(row.messages)) {
    // The conversation displays the sender, time, body and attachment previews.
    // Keep IDs and raw attachment references accessible in the record details.
    remaining.messages = rows(row.messages).map(message => Object.fromEntries(
      Object.entries(message).filter(([key]) => !["text", "created_at", "author_role"].includes(key))
    ));
  }
  return <div className="grid min-w-0 gap-2">
    {!legacy && module === "reports" && <ReportIdentities row={row} />}
    <dl className="grid overflow-hidden rounded-lg border bg-border gap-px sm:grid-cols-2">
      {fields.filter(key => key === "approved_at" || key in row).map(key => {
        const value = row[key];
        const long = ["statement", "reason", "resolution", "description", "evidence", "review_reason", "config"].includes(key);
        return <div key={key} className={`grid min-w-0 grid-cols-[5em_minmax(0,1fr)] items-baseline gap-x-2 bg-card px-3 py-1.5 ${long ? "sm:col-span-2" : ""}`}>
          <dt className="text-xs text-muted-foreground">{legacy && legacyOperationAmounts.has(key) ? label(key).replace("（积分）", "") + "（旧单位）" : fieldNames[key] || label(key)}</dt>
          <dd className="min-w-0 whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">
            {!legacy && ["account_name","account_id"].includes(key) && row[key === "account_name" ? "account_id" : key] ? <UserReference id={str(row.account_id)} text={key === "account_name" ? str(value) : undefined} tenantId={str(row.tenant_id)} canOpen backLabel={getModule(module)?.title} /> : legacy && legacyOperationAmounts.has(key) ? str(value) || "—" : value && typeof value === "object" ? <DataView data={legacy ? legacyDisplayData(value) : value} /> : display(value, key) || "—"}
          </dd>
        </div>;
      })}
    </dl>
    {Object.keys(remaining).length > 0 && <details className="rounded-lg border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">更多记录信息</summary>
      <div className="border-t p-3"><DataView data={legacy ? legacyDisplayData(remaining) : remaining} /></div>
    </details>}
  </div>;
}

export function ExchangeCodeResult({ result, onDismiss, onCopyError }: {
  result?: Row;
  onDismiss: () => void;
  onCopyError: () => void;
}) {
  const code = str(result?.code);
  return <section className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 sm:p-5" aria-label="本次生成结果">
    <h2 className="text-base font-semibold">本次生成结果</h2>
    {!result ? <p className="text-sm text-muted-foreground">生成后可在这里复制或下载兑换码。</p> : <>
      {code && <div className="grid min-w-0 gap-3 rounded-lg bg-muted/50 p-3 sm:flex sm:items-center sm:justify-between">
        <code className="select-all break-all text-sm font-semibold">{code}</code>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" onClick={() => void navigator.clipboard.writeText(code).catch(onCopyError)}>复制兑换码</Button>
          <Button size="sm" variant="outline" onClick={() => download("兑换码.txt", code)}>下载</Button>
        </div>
      </div>}
      <OperationsDetail module="cdk" row={Object.fromEntries(Object.entries(result).filter(([key]) => key !== "code"))} />
      <Button className="justify-self-start" size="sm" variant="ghost" onClick={onDismiss}>收起结果</Button>
    </>}
  </section>;
}
