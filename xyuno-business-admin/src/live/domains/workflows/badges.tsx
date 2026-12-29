import { StatusBadge } from "../../shared/status-badge";
import { sourceNames, stateNames } from "./shared";
import { conclusionNames } from "./labels";
import { workflowStatusTone } from "./status-tone";

export function WorkOrderSourceBadge({ value }: { value: string }) {
  return <StatusBadge label={(Object.hasOwn(sourceNames, value) ? sourceNames[value] : "未知来源")} tone="neutral" title={Object.hasOwn(sourceNames, value) ? undefined : value} />;
}
export function WorkOrderProgressBadge({ value }: { value: string }) {
  return <StatusBadge label={(Object.hasOwn(stateNames, value) ? stateNames[value] : "未知进度")} className="min-w-max whitespace-nowrap" tone={workflowStatusTone(value)} title={Object.hasOwn(stateNames, value) ? undefined : value} />;
}
export function WorkOrderConclusionBadge({ value }: { value: string }) {
  const tone = value === "approved" || value === "verified_paid" ? "success" : value === "rejected" ? "danger" : value === "upheld" || value === "refund_handled" ? "warning" : "neutral";
  return <StatusBadge label={(Object.hasOwn(conclusionNames, value) ? conclusionNames[value] : value && value !== "undecided" ? "未知结论" : "未决定")} className="min-w-max whitespace-nowrap" tone={tone} title={Object.hasOwn(conclusionNames, value) || value === "undecided" ? undefined : value} />;
}
