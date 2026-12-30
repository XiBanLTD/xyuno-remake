import { LegacyReadonlyApp } from "@/live/compat/v0/legacy-gate";
import { ErrorRecovery } from "@xinyuzhou/admin-ui/admin";
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from "react";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useAdmin } from "@/live/auth/session";
import {
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  Outlet,
  Link,
  useParams,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { Shell } from "./shell";
import { supportModules } from "./support-access";
import { getModule, systemInfo } from "@/app/navigation";
import { Button } from "@/components/ui/button";
import { ListState } from "@/live/shared/lists/list-layout";
const pageLoading = <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在加载页面…</p></DeferredLoading>;
// Module pages load on first visit; the shell, workbench and message center stay in the main bundle.
const pageLoaders: (() => Promise<unknown>)[] = [];
function page<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  type Page = M[K] extends ComponentType<infer P> ? ComponentType<P> : never;
  pageLoaders.push(load);
  return lazy(async () => ({ default: (await load())[name] as Page }));
}
/** Loads every module page ahead of time, e.g. before tests that switch pages within one tick. */
export const preloadPages = () => Promise.all(pageLoaders.map(load => load()));
const Workbench = page(() => import("@/live/domains/workbench/workbench"), "Workbench");
const MessageCenter = page(() => import("@/live/domains/workbench/workbench-messages"), "MessageCenter");
const ExchangeCodesPage = page(() => import("@/live/domains/exchange-codes/page"), "ExchangeCodesPage");
const OperationsPage = page(() => import("@/live/shared/operations/page"), "OperationsPage");
const TaxonomyPage = page(() => import("@/live/domains/content/taxonomy-page"), "TaxonomyPage");
const PromptsPage = page(() => import("@/live/domains/prompts/page"), "PromptsPage");
const PromptBindingsPage = page(() => import("@/live/domains/prompts/bindings-page"), "PromptBindingsPage");
const PromptRecordsPage = page(() => import("@/live/domains/prompts/records"), "PromptRecordsPage");
const NoticesPage = page(() => import("@/live/domains/content/notices-page"), "NoticesPage");
const BadgesPage = page(() => import("@/live/domains/content/badges-page"), "BadgesPage");
const PaymentOffersPage = page(() => import("@/live/domains/commerce/payment-offers-page"), "PaymentOffersPage");
const BenefitsPage = page(() => import("@/live/domains/commerce/benefits-page"), "BenefitsPage");
const CreatorRevenuePage = page(() => import("@/live/domains/commerce/creator-revenue-page"), "CreatorRevenuePage");
const PurposePricesPage = page(() => import("@/live/domains/billing/purpose-prices-page"), "PurposePricesPage");
const InvitePolicyPage = page(() => import("@/live/domains/invitations/invite-policy-page"), "InvitePolicyPage");
const WorkflowPage = page(() => import("@/live/domains/workflows/editor"), "WorkflowPage");
const WorkOrdersPage = page(() => import("@/live/domains/workflows/orders"), "WorkOrdersPage");
const WorkloadPage = page(() => import("@/live/domains/workload/page"), "WorkloadPage");
const AnnouncementsPage = page(() => import("@/live/domains/content/announcements-page"), "AnnouncementsPage");
const AccountsPage = page(() => import("@/live/domains/accounts/accounts-page"), "AccountsPage");
const BillingWalletPage = page(() => import("@/live/domains/billing/billing-wallet"), "BillingWalletPage");
const DataStatisticsPage = page(() => import("@/live/domains/analytics/data-statistics"), "DataStatisticsPage");
const ModelUsagePage = page(() => import("@/live/domains/billing/model-usage"), "ModelUsagePage");
const SystemInfo = page(() => import("@/live/domains/system/system-info"), "SystemInfo");
const BusinessCommunication = page(() => import("@/live/domains/system/business-communication"), "BusinessCommunication");
const DataAccessPage = page(() => import("@/live/domains/system/data-access"), "DataAccessPage");
const ContentProvenancePage = page(() => import("@/live/domains/content-provenance/page"), "ContentProvenancePage");
const Analytics = page(() => import("@/live/domains/analytics/dashboard"), "Analytics");
const AuditDashboardPage = page(() => import("@/live/security-audit"), "AuditDashboardPage");
const UserContentAuditsPage = page(() => import("@/live/security-audit"), "UserContentAuditsPage");
const UserSafetyPage = page(() => import("@/live/security-audit"), "UserSafetyPage");
const AuditSettingsPage = page(() => import("@/live/security-audit"), "AuditSettingsPage");
export type Search = {
  q?: string;
  status?: string | string[];
  tenant?: string[];
  page?: number;
  [key: string]: string | string[] | number | undefined;
};
const keys = [
  "dashboard_tenant_id", "error_code", "failure_feature", "failure_page", "failure_from", "failure_to", "dimension", "scenario", "start_date", "end_date", "audit_source", "model_id", "model_version", "policy_ref", "policy_version", "metric", "risk_category", "from_dashboard", "audit_view", "msg_filter", "back",
  "q",
  "tab",
  "page",
  "status",
  "statuses",
  "roles", "methods", "ownership", "tags", "alert_status", "alert_page", "alert_size", "provider_days",
  "exec_sort", "exec_cursor", "exec_limit", "execution_channel", "execution_status", "ledger_sort", "ledger_cursor", "ledger_limit", "ledger_kinds", "enabled",
  "access_q", "access_history", "access_check", "access_route", "access_channels", "access_modes", "access_states", "access_sort",
  "visibilities",
  "filter_age_rating","filter_is_read","filter_target_type","filter_kind","filter_enabled",
  "states",
  "sources",
  "conclusions",
  "tenant_id",
  "policy_tenant_id",
  "return_account_id", "return_account_tenant", "return_account_query",
  "account_id",
  "user_id",
  "user_name",
  "model",
  "usage_id", "pricing_ref", "price_revision", "model_return_query",
  "channel",
  "request_id",
  "metric",
  "date_from",
  "date_to",
  "cursor",
  "limit",
  "record",
  "record_id",
  "missing",
  "beta",
  "account_type",
  "view",
  "feature",
  "range",
  "sort",
  "kind",
  "domain",
  "source",
  "queue",
  "activity_date",
  "ledger_entry_id", "work_order_id", "from_usage_id", "from_wallet", "usage_view",
  "wb_queue", "wb_trend", "wb_from", "wb_to",
  "moderation_status",
  "tag",
  "author",
  "from",
  "to",
  "push_page",
  "push_limit",
  "push_q",
  "audit_record_id", "audit_return_tab", "audit_q", "audit_risk", "audit_size", "audit_page", "audit_linked", "risk_page", "risk_review_id", "risk_return_id",
];
const root = createRootRoute({
  component: () => (
    <Shell>
      <LegacyReadonlyApp><SupportAccess><Outlet /></SupportAccess></LegacyReadonlyApp>
    </Shell>
  ),
  validateSearch: (s: Record<string, unknown>): Search =>
    Object.fromEntries(
      keys
        .filter((k) => typeof s[k] === "string" || ((k === "limit" || k === "page") && Number.isInteger(s[k])))
        .map((k) => [k, String(s[k])]),
    ),
  notFoundComponent: PageNotFound,
});
function PageNotFound() {
  return <ListState title="页面不存在" description="链接可能已失效，或该页面已调整。"
    action={<Button variant="outline" asChild><Link to="/" search={{}}>返回工作台</Link></Button>} />;
}
function SupportAccess({ children }: { children: ReactNode }) {
  const { profile } = useAdmin();
  const navigate = useNavigate();
  const path = useRouterState({ select: state => state.location.pathname });
  const limited = profile.access === "review_tickets";
  const allowed = path === "/sign-out" || supportModules(profile).some(id => path === "/" + id);
  useEffect(() => {
    if (limited && !allowed) void navigate({ to: "/$module", params: { module: "tickets" }, search: {}, replace: true });
  }, [limited, allowed, navigate]);
  return limited && !allowed ? <p role="status">正在进入客服工作区…</p> : children;
}
const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: () => <Suspense fallback={pageLoading}><Workbench /></Suspense>,
});
const moduleRoute = createRoute({
  getParentRoute: () => root,
  path: "$module",
  beforeLoad: ({ params, search }) => {
    if (params.module === "card-audits" || params.module === "conversation-audits")
      throw redirect({ to: "/$module", params: { module: "content-audits" }, search: { ...search, tab: params.module === "card-audits" ? "card" : "conversation" }, replace: true });
    if (params.module === "prices" || params.module === "model-usage")
      throw redirect({ to: "/$module", params: { module: "system-models" }, search, replace: true });
    if (params.module === "business-capabilities")
      throw redirect({ to: "/$module", params: { module: systemInfo.id }, search: {}, replace: true });
  },
  component: () => <Suspense fallback={pageLoading}><ModulePage /></Suspense>,
});
function ModulePage() {
  const { module: id } = useParams({ from: "/$module" });
  const search = root.useSearch();
  if (id === "work-categories" || id === "recommended-tags") return <TaxonomyPage key={id} kind={id === "work-categories" ? "category" : "tag"} />;
  if (id === "prompts") return <PromptsPage />;
  if (id === "prompt-bindings") return <PromptBindingsPage />;
  if (id === "prompt-exports" || id === "prompt-sends") return <PromptRecordsPage key={id} kind={id === "prompt-exports" ? "export" : "send"} />;
  if (id === "service-connections") return <BusinessCommunication />;
  if (id === "data-access") return <DataAccessPage />;
  if (id === "audit-dashboard") return <AuditDashboardPage />;
  if (id === "content-audits") return <UserContentAuditsPage />;
  if (id === "user-safety") return <UserSafetyPage />;
  if (id === "generated-content") return <ContentProvenancePage />;
  if (id === "content-trace") return <ContentProvenancePage inspect />;
  if (id === "audit-settings") return <AuditSettingsPage />;
  if (id === "system-models") return <ModelUsagePage key={id} />;
  if (id === "purpose-prices") return <PurposePricesPage />;
  if (id === "benefits") return <BenefitsPage />;
  if (id === "creator-revenue") return <CreatorRevenuePage />;
  if (id === "payment-offers") return <PaymentOffersPage />;
  if (id === "badges") return <BadgesPage />;
  if (id === "notices") return <NoticesPage />;
  if (id === "billing" && !search.usage_id && (search.view === "wallet" || search.account_id))
    return <BillingWalletPage />;
  if (id === "billing") return <ModelUsagePage key={id} billing />;
  if (!getModule(id)) return <PageNotFound />;
  if (id === "invite-policy") {
    const tenant = typeof search.tenant_id === "string" ? search.tenant_id : "";
    return <InvitePolicyPage key={tenant} tenant={tenant} />;
  }
  if (id === "overview") return <Workbench />;
  if (id === "workflows") {
    const tenant = typeof search.tenant_id === "string" ? search.tenant_id.trim() : "";
    const source = typeof search.source === "string" ? search.source : "";
    const domain = typeof search.domain === "string" ? search.domain : "";
    return <WorkflowPage key={JSON.stringify([domain, source, tenant])}
      initialDomain={domain} initialSource={source} createTenant={tenant}
      creditTenant={source === "credit_grant" ? tenant : ""} />;
  }
  if (id === "work-orders") return <WorkOrdersPage />;
  if (id === "workload") return <WorkloadPage />;
  if (id === "data-statistics") return <DataStatisticsPage />;
  if (id === "accounts") return <AccountsPage />;
  if (id === "cdk") return <ExchangeCodesPage />;
  if (id === "announcements") return <AnnouncementsPage />;
  if (id === systemInfo.id) return <SystemInfo />;
  return id === "dashboard" ? (
    <Analytics />
  ) : (
    <OperationsPage key={id} module={id} />
  );
}
function SignOut() {
  const { logout } = useAdmin();
  const navigate = useNavigate();
  useEffect(() => {
    void navigate({ to: "/", search: {}, replace: true }).then(logout);
  }, [navigate, logout]);
  return null;
}
const messages = createRoute({ getParentRoute: () => root, path: "messages", component: () => <Suspense fallback={pageLoading}><MessageCenter /></Suspense> });
const signOut = createRoute({
  getParentRoute: () => root,
  path: "sign-out",
  component: SignOut,
});
export const router = createRouter({
  defaultErrorComponent: ErrorRecovery,
  routeTree: root.addChildren([index, moduleRoute, messages, signOut]),
  defaultPreload: "intent",
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
