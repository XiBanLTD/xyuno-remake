import { useEffect } from "react";
import { useAdmin } from "@/live/session";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  Link,
  useParams,
  useNavigate,
} from "@tanstack/react-router";
import { Shell } from "./shell";
import { OperationsPage } from "@/live/pages";
import { InvitePolicyPage } from "@/live/invite-policy-page";
import { WorkflowPage } from "@/live/workflows/editor";
import { WorkOrdersPage } from "@/live/workflows/orders";
import { AccountsPage } from "@/live/accounts-page";
import { ModelUsagePage } from "@/live/model-usage";
import { BusinessCapabilities } from "@/live/business-capabilities";
import { Analytics } from "@/live/dashboard";
import { getModule } from "@/app/navigation";
export type Search = {
  q?: string;
  status?: string | string[];
  tenant?: string[];
  page?: number;
  [key: string]: string | string[] | number | undefined;
};
const keys = [
  "q",
  "status",
  "tenant_id",
  "policy_tenant_id",
  "account_id",
  "user_id",
  "model",
  "usage_id",
  "cursor",
  "record",
  "missing",
  "beta",
  "account_type",
  "view",
  "feature",
  "metric",
  "range",
  "kind",
  "domain",
  "queue",
  "moderation_status",
  "tag",
  "author",
  "from",
  "to",
  "push_page",
  "push_q",
];
const root = createRootRoute({
  component: () => (
    <Shell>
      <Outlet />
    </Shell>
  ),
  validateSearch: (s: Record<string, unknown>): Search =>
    Object.fromEntries(
      keys
        .filter((k) => typeof s[k] === "string")
        .map((k) => [k, s[k] as string]),
    ),
  notFoundComponent: () => (
    <div>
      <h1>页面不存在</h1>
      <Link to="/" search={{}}>
        返回工作台
      </Link>
    </div>
  ),
});
const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: () => <OperationsPage module="overview" />,
});
const moduleRoute = createRoute({
  getParentRoute: () => root,
  path: "$module",
  component: ModulePage,
});
function ModulePage() {
  const { module: id } = useParams({ from: "/$module" });
  const search = root.useSearch();
  if (id === "model-usage" || (id === "billing" && search.usage_id))
    return <ModelUsagePage key={id} detail={id === "billing"} />;
  if (!getModule(id)) return <h1>页面不存在</h1>;
  if (id === "invite-policy") {
    const tenant = typeof search.tenant_id === "string" ? search.tenant_id : "";
    return <InvitePolicyPage key={tenant} tenant={tenant} />;
  }
  if (id === "workflows") return <WorkflowPage />;
  if (id === "work-orders") return <WorkOrdersPage />;
  if (id === "accounts") return <AccountsPage />;
  if (id === "business-capabilities") return <BusinessCapabilities />;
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
const signOut = createRoute({
  getParentRoute: () => root,
  path: "sign-out",
  component: SignOut,
});
export const router = createRouter({
  routeTree: root.addChildren([index, moduleRoute, signOut]),
  defaultPreload: "intent",
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
