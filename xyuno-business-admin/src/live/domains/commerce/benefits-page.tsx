import { useState } from "react";
import { toast } from "sonner";
import { DataTable, ListPage } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { useTableColumns } from "@/lib/table-columns";
import { useResourceRead } from "../../infra/resource";
import { rows, str, type Row } from "../../infra/api";
import { RequestNotification } from "../../shared/lists/request-notification";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ActionDialog } from "../../shared/action-dialog";
import { display } from "../../shared/display";
import { benefitsForm } from "./benefits-form";
const bucketNames: Record<string, string> = { general: "永久通用", free: "永久免费", timed: "限时免费", timed_general: "限时通用" };
const points = (value: unknown) => Number(value ?? 0).toLocaleString("zh-CN");
/** The benefit policy in force and its publication. Only a superadmin can read or publish it. */
export function BenefitsPage() {
  const current = useResourceRead("product/benefits");
  const { data, error, loading, refresh } = current;
  const [editor, setEditor] = useState(false);
  const policy = (data ?? {}) as Row;
  const sources = ((policy.rewards ?? {}) as Row).sources as Record<string, Row> | undefined;
  const tiers: Row[] = data ? [{ id: "ordinary", name: "普通用户", opening: policy.opening, daily: policy.daily, unlimited: false, ordinary: true }, ...rows(policy.tiers)] : [];
  const prefs = useTableColumns<Row>("business", "benefits", [
    { id: "name", header: "档位", cell: tier => <>{str(tier.name)}{!tier.ordinary && <span className="ms-2 text-xs text-muted-foreground">{str(tier.id)}</span>}</> },
    { id: "opening", header: "开通赠电（点）", align: "end", cell: tier => points(tier.opening) },
    { id: "opening_bucket", header: "开通发放", cell: tier => bucketNames[str(sources?.[tier.ordinary ? "registration" : `${str(tier.id)}:opening`]?.bucket)] ?? "—" },
    { id: "daily", header: "每日签到电量（点）", align: "end", cell: tier => points(tier.daily) },
    { id: "daily_bucket", header: "每日发放", cell: tier => bucketNames[str(sources?.[tier.ordinary ? "checkin" : `${str(tier.id)}:daily`]?.bucket)] ?? "—" },
    { id: "free", header: "每日 FREE 次数", align: "end", cell: tier => tier.unlimited ? "不限次" : tier.ordinary ? points(policy.free_rounds) : "按普通用户" },
  ]);
  const limits = ((policy.rewards ?? {}) as Row).limits as Record<string, Row> | undefined;
  return <>
    <ListPage label="权益策略"
      filters={<ListToolbar embedded refresh={refresh} loading={loading} actions={<>
        {data && <StatusBadge tone={policy.daily_plan ? "success" : "neutral"}>{policy.daily_plan ? "每日权益已启用" : "每日权益未启用"}</StatusBadge>}
        {data && <span className="text-sm text-muted-foreground">当前版本 {str(policy.revision)}{policy.updated_by ? ` · ${str(policy.updated_by)} 于 ${display(policy.created_at, "created_at")}` : "（尚未发布）"}</span>}
        <Button disabled={!data} onClick={() => setEditor(true)}>发布新版本</Button>
      </>} />}>
      <RequestNotification message={error} retained={!!data} onRetry={refresh} />
      {data && <p className="text-sm text-muted-foreground">
        限时通用电量持有上限 {points(limits?.timed_general?.limit)} 点，超出时{limits?.timed_general?.overflow === "reject" ? "整笔拒绝" : "只发放剩余额度"}。限时电量到期为下一个北京时间 04:00。
      </p>}
      <DataTable columnEditor={prefs.editor} rowOffset={0} rows={tiers} rowKey={tier => str(tier.id)}
        loading={!data && loading && <p className="p-8 text-center text-sm text-muted-foreground" role="status">正在加载…</p>}
        empty={error ? null : <p className="p-8 text-center text-sm text-muted-foreground" role="status">暂无权益策略</p>}
        columns={prefs.visibleColumns} sizing={prefs.sizing} />
    </ListPage>
    {editor && data && <ActionDialog drawer spec={benefitsForm(policy)} onClose={() => setEditor(false)} onSaved={() => { setEditor(false); toast.success("权益策略已发布"); refresh(); }} />}
  </>;
}
