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
import { modules } from "./modules";
import { ModulePage } from "@/features/module-page";
const searchKeys = [
  "app",
  "q",
  "day",
  "queue",
  "from",
  "to",
  "status",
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
    return bootstrap || preview ? (
      <Shell key={bootstrap?.principal.id || "preview"}>
        <Outlet />
      </Shell>
    ) : (
      <Login />
    );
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
  if (m.root && !preview && bootstrap?.principal.role !== "superadmin")
    return <p>当前管理身份无权访问此页面。</p>;
  if (id === "admin-users") return <AdminUsers />;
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
  routeTree: root.addChildren([index, page]),
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
