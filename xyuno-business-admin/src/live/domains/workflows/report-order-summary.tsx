import { object, rows, str, type Row } from "../../infra/api";
import { WorkOrderConclusionBadge } from "./badges";
import { actionNames } from "./labels";

export function ReportDecisionSummary({ order }: { order: Row }) {
  const action = str(order.action), evidence = object(order.evidence);
  const expected = action === "hide_suspend" ? ["hide", "suspend"] : ["hide", "suspend", "reject_review"].includes(action) ? [action] : [];
  const effects = rows(object(order.result).action_results);
  if (!order.conclusion) return null;
  const label = (kind: string) => kind === "hide" && evidence.target_type === "publication" ? "下架作品" : actionNames[kind];
  return <div className="mt-3 grid gap-3 text-sm">
    {!!order.conclusion && <div className="flex flex-wrap items-center gap-2"><WorkOrderConclusionBadge value={str(order.conclusion)} />{!expected.length && <span>{actionNames[action] || "执行动作待核实"}</span>}</div>}
    {order.reason && <p className="whitespace-pre-wrap break-words"><span className="text-muted-foreground">审核原因：</span>{str(order.reason)}</p>}
    {order.conclusion && <div className="divide-y border-t">
      {action === "none" && <p className="py-2">仅记录审核结论，本次未执行处罚。</p>}
      {expected.map(kind => {
        const target = str(evidence[kind === "suspend" ? "target_account_id" : kind === "reject_review" ? "target_review_id" : "target_id"]);
        const matches = effects.filter(effect => effect.action === kind);
        const confirmed = order.state === "completed" && order.conclusion === "upheld" && !!target && matches.length === 1 && matches[0].status === "applied" && str(matches[0].target_id) === target;
        return <p key={kind} className="flex flex-wrap justify-between gap-2 py-2"><span>{label(kind)}</span><span className={confirmed ? "text-success" : "text-muted-foreground"}>{confirmed ? "回执确认已执行" : "执行结果待核实"}</span></p>;
      })}
      {effects.some(effect => !expected.includes(str(effect.action))) && <p className="py-2">存在与审核动作不一致的回执，需核实。</p>}
    </div>}
  </div>;
}
