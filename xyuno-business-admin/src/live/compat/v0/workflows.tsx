import { useAdmin } from "../../auth/session";
import { useQuery } from "../../infra/query";
import { WorkOrdersPage } from "../../domains/workflows/orders";
import { WorkflowPage } from "../../domains/workflows/editor";

// Old authority adapters share the existing UI and engine, with legacy action choices.
export function LegacyCreatorOrders() {
  return <WorkOrdersPage fixedSource="creator" />;
}
export function LegacyReportOrders() {
  return <WorkOrdersPage fixedSource="report" />;
}
export function LegacyWorkOrders() {
  const { profile } = useAdmin();
  return <WorkOrdersPage fixedSource={profile.access === "review_tickets" ? "publication" : ""} allowedSources={["publication", "creator", "report"]} />;
}
export function LegacyCreatorWorkflows() {
  const [query] = useQuery();
  const source = ["publication", "creator", "report"].includes(query.source) ? query.source : query.domain === "report" ? "report" : query.domain === "review" ? "publication" : "creator";
  return <WorkflowPage key={JSON.stringify([source, query.tenant_id])} initialDomain={source} initialSource={source} allowedSources={["publication", "creator", "report"]} allowedReportActions={["none", "hide", "suspend"]} createTenant={query.tenant_id || ""} />;
}
