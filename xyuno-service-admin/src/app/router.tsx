import { ErrorRecovery, RouteAccess } from "@xinyuzhou/admin-ui/admin";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useParams,
  Link,
} from "@tanstack/react-router";
import { useSession } from "@/api/session";
import { AdminUsers } from '@/features/admin-users';
import { Login } from "@/features/login";
import { AuditPage } from "@/features/audit-page";
import { Workspace } from "@/features/workspace";
import { Shell } from "./shell";
import { canAccessModule, modules, type Module } from "./modules";
import { CommunicationPage } from "@/features/communication/page";
import { ModulePage } from "@/features/module-page";
import { ModelCatalogPage } from "@/features/model-catalog-page";
const searchKeys = [
  "app",
  "q",
  "day",
  "queue",
  "from",
  "to",
  "status",
  "statuses",
  "target",
  "as_of",
];
const validateSearch = (s: Record<string, unknown>) =>
  Object.fromEntries(
    searchKeys
      .filter((k) => typeof s[k] === "string")
      .map((k) => [k, s[k] as string]),
  );
const root = createRootRoute({
  validateSearch,
  component: () => {
    const { bootstrap, preview } = useSession();
    return <RouteAccess allowed={!!bootstrap || preview} fallback={<Login />}>
      <Shell key={bootstrap?.principal.id || "preview"}>
        <Outlet />
      </Shell>
    </RouteAccess>;
  },
  notFoundComponent: () => (
    <div>
      页面不存在。<Link to="/">返回总览</Link>
    </div>
  ),
});
function Page() {
  const { module: id } = useParams({ from: "/$module" });
  const m = modules.find((m) => m.id === id);
  const { bootstrap, preview } = useSession();
  if (!m) return <p>页面不存在</p>;
  return <RouteAccess allowed={canAccessModule(m, preview, bootstrap?.principal.role)}>
    <ServiceModule module={m} />
  </RouteAccess>;
}
function ServiceModule({ module: m }: { module: Module }) {
  const id = m.id;
  if (id === "model-catalog") return <ModelCatalogPage />;
  if (id === "admin-users") return <AdminUsers />;
  if (id === "service-connections") return <CommunicationPage />;
  if (id === "audit") return <AuditPage />;
  if (["overview", "dashboard"].includes(id))
    return <Workspace key={id} dashboard={id === "dashboard"} />;
  return <ModulePage key={m.id} module={m} />;
}
const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: () => <Workspace dashboard={false} />,
});
const page = createRoute({
  getParentRoute: () => root,
  path: "$module",
  validateSearch,
  component: Page,
});
export const router = createRouter({
  defaultErrorComponent: ErrorRecovery,
  routeTree: root.addChildren([index, page]),
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
