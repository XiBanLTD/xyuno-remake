import { useQuery } from "./infra/query";
import { useState, useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { ListPanel } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAdmin } from "./auth/session";
import {
  adminRequest,
  ApiError,
  object,
  rows,
  str,
  type Row,
} from "./infra/api";
import { useAuditData } from "./security-audit-data";
import { RequestNotification } from "./shared/lists/request-notification";
import { GuardedDialog } from "@/components/shared/dialog";

export const canReviewRisk = (profile: Row) =>
  profile.role === "superadmin" ||
  (profile.role === "reviewer" &&
    [profile.permissions, profile.capabilities].some(
      (value) =>
        Array.isArray(value) && value.includes("product.security-risk.review"),
    ));
export const riskAttribution = (row: Row) =>
  ({
    current_user: "当前用户输入",
    mixed_context: "混合上下文（不可归因用户）",
    model_output: "模型输出",
  })[str(object(row.evidence).input_attribution)] ||
  (row.direction === "output" ? "模型输出" : "输入归属未确认");
const reviewNote = (row: Row) => {
  const attribution = str(object(row.evidence).input_attribution);
  if (row.direction === "output" || attribution === "model_output")
    return "模型输出风险不计为用户违规，复核结论不会自动处罚账号。";
  if (attribution === "mixed_context")
    return "混合上下文无法归因于当前用户，不计为用户违规。";
  if (attribution === "current_user")
    return "当前用户输入风险须经人工复核确认后才计为用户违规，复核结论不会自动处罚账号。";
  return "输入归属尚未确认，不计为用户违规；请先核实关联证据。";
};
function riskLabels(value: unknown): string {
  let labels = value;
  if (typeof labels === "string" && labels.trim().startsWith("[")) {
    try {
      labels = JSON.parse(labels);
    } catch {
      return str(labels);
    }
  }
  return Array.isArray(labels)
    ? labels
        .map((label) => str(label))
        .filter(Boolean)
        .join("、") || "—"
    : str(labels) || "—";
}
const names: Record<string, string> = {
  pending: "待人工复核",
  confirmed: "已确认风险",
  dismissed: "已驳回",
  input: "用户输入",
  output: "模型输出",
  card: "卡片",
};
function Review({
  item,
  close,
  saved,
}: {
  item: Row;
  close: () => void;
  saved: () => void;
}) {
  const { token, target, profile } = useAdmin();
  const read = useAuditData(
    "/risk-reviews/" + encodeURIComponent(str(item.id)),
  );
  const record = read.data;
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState("");
  async function verify() {
    setBusy(true);
    try {
      const latest = await adminRequest(
        token,
        "product/security-audit/risk-reviews/" +
          encodeURIComponent(str(item.id)),
        "GET",
        undefined,
        undefined,
        target,
      );
      read.replace(latest);
      setBlocked(false);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "核实失败");
    } finally {
      setBusy(false);
    }
  }
  async function decide(conclusion: string) {
    if (
      !record ||
      record.state !== "pending" ||
      busy ||
      blocked ||
      read.loading ||
      !reason.trim()
    )
      return;
    setBusy(true);
    setError("");
    try {
      await adminRequest(
        token,
        "product/security-audit/risk-reviews/" +
          encodeURIComponent(str(item.id)) +
          "/decision",
        "POST",
        { revision: record.revision, conclusion, reason: reason.trim() },
        undefined,
        target,
      );
      saved();
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "提交失败");
      if (!(e instanceof ApiError) || e.uncertain || e.status === 409)
        setBlocked(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <GuardedDialog
      title="风险人工复核"
      onClose={close}
      dirty={!!reason}
      busy={busy || blocked}
    >
      <RequestNotification
        message={read.error || error}
        retained={!!record}
        onRetry={() => void verify()}
      />
      {blocked && (
        <Button variant="outline" disabled={busy} onClick={() => void verify()}>
          核实本工单最新结果
        </Button>
      )}
      {!record && <p role="status">正在读取复核工单…</p>}
      {record && (
        <div className="grid min-w-0 gap-4 break-words text-sm [overflow-wrap:anywhere]">
          <p>
            账号 {str(record.account_id)} · {riskAttribution(record)} ·{" "}
            {names[str(record.state)]}
          </p>
          <p>{reviewNote(record)}</p>
          <dl className="grid grid-cols-2 gap-2">
            {[
              ["审计编号", record.audit_record_id],
              ["创建时间", record.created_at],
              ["风险标签", object(record.evidence).risk_level],
              ["模型", object(record.evidence).model_id],
              ["策略", object(record.evidence).policy_ref],
              ["风险分类", riskLabels(object(record.evidence).labels)],
              ["检测请求", object(record.evidence).detection_request_id],
              ["检测时间", object(record.evidence).request_time],
            ].map(([label, value]) => (
              <div key={str(label)} className="min-w-0">
                <dt className="text-muted-foreground">{str(label)}</dt>
                <dd className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {str(value) || "—"}
                </dd>
              </div>
            ))}
          </dl>
          {record.state === "confirmed" &&
            record.counts_as_user_violation === true &&
            record.direction !== "output" &&
            profile.role === "superadmin" && (
              <Button variant="outline" asChild>
                <Link
                  to="/$module"
                  params={{ module: "accounts" }}
                  search={{
                    record: str(record.account_id),
                    tenant_id: str(record.tenant_id),
                  }}
                >
                  人工账号处置
                </Link>
              </Button>
            )}
          <p>人工理由：{str(record.reason) || "尚未填写"}</p>
          {record.state === "pending" && (
            <>
              <label className="grid gap-2">
                复核理由
                <Input
                  maxLength={2000}
                  value={reason}
                  disabled={busy || blocked}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <div className="flex gap-2">
                <Button
                  disabled={
                    busy ||
                    blocked ||
                    read.loading ||
                    !reason.trim() ||
                    !!read.error
                  }
                  onClick={() => void decide("confirmed")}
                >
                  确认风险
                </Button>
                <Button
                  variant="outline"
                  disabled={
                    busy ||
                    blocked ||
                    read.loading ||
                    !reason.trim() ||
                    !!read.error
                  }
                  onClick={() => void decide("dismissed")}
                >
                  驳回风险
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </GuardedDialog>
  );
}
export function RiskReviewsPage() {
  const { profile, target } = useAdmin();
  const allowed = target.version === "v1" && canReviewRisk(profile);
  if (!allowed) return <p role="status">当前账号没有安全风险复核权限。</p>;
  return <RiskQueue />;
}
function RiskQueue() {
  const [query, patchQuery] = useQuery();
  const [account, setAccount] = useState(query.account_id || "");
  useEffect(() => setAccount(query.account_id || ""), [query.account_id]);
  const page = Math.max(1, Number(query.risk_page) || 1);
  const setPage = (value: number) => patchQuery({ risk_page: String(value) });
  const [selected, setSelected] = useState<Row>();
  const params = new URLSearchParams({ page: String(page) });
  for (const key of ["account_id", "tenant_id", "audit_record_id"])
    if (query[key]?.trim()) params.set(key, query[key].trim());
  const read = useAuditData("/risk-reviews?" + params);
  const items = rows(read.data?.items);
  return (
    <ListPanel label="风险复核工单">
      <h2 className="font-semibold">风险复核工单</h2>
      {query.audit_record_id && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="min-w-0 break-all">
            关联审计：{query.audit_record_id}
          </span>
          <Button
            variant="outline"
            onClick={() =>
              patchQuery({
                tab:
                  query.audit_return_tab === "card" ? "card" : "conversation",
                record_id: query.audit_record_id,
                audit_record_id: undefined,
                audit_return_tab: undefined,
              })
            }
          >
            返回关联审计
          </Button>
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          patchQuery({
            account_id: account.trim() || undefined,
            risk_page: undefined,
          });
        }}
      >
        <Input
          aria-label="账号编号"
          placeholder="按账号编号查询"
          value={account}
          onChange={(e) => setAccount(e.target.value)}
        />
        <Button type="submit" variant="outline">
          查询
        </Button>
        <Button type="button" variant="outline" onClick={read.refresh}>
          刷新
        </Button>
      </form>
      <RequestNotification
        message={read.error}
        retained={!!read.data}
        onRetry={read.refresh}
      />
      {read.loading && !read.data && <p role="status">正在读取风险队列…</p>}
      {items.map((item) => (
        <div
          key={str(item.id)}
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b py-3 text-sm"
        >
          <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">
            审计 {str(item.audit_record_id)} · {str(item.account_id)} ·{" "}
            {riskAttribution(item)} · {names[str(item.state)]}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setSelected(item)}
            >
              查看与复核
            </Button>
            <Button size="sm" variant="outline" asChild>
              <Link
                to="/$module"
                params={{ module: "user-safety" }}
                search={{
                  account_id: str(item.account_id),
                  tenant_id: str(item.tenant_id),
                }}
              >
                用户画像
              </Link>
            </Button>
          </div>
        </div>
      ))}
      {read.data && !items.length && <p>暂无符合条件的风险工单</p>}
      <div className="flex items-center gap-3">
        <Button
          variant="outline"
          disabled={page === 1 || read.loading}
          onClick={() => setPage(page - 1)}
        >
          上一页
        </Button>
        <span>第 {page} 页</span>
        <Button
          variant="outline"
          disabled={items.length < 25 || read.loading}
          onClick={() => setPage(page + 1)}
        >
          下一页
        </Button>
      </div>
      {selected && (
        <Review
          item={selected}
          close={() => setSelected(undefined)}
          saved={read.refresh}
        />
      )}
    </ListPanel>
  );
}
