import { lazy, Suspense, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useAdmin } from "../../auth/session";
import { useAdminTarget } from "../../infra/target";
import { legacyCanAccess } from "./legacy-product";
import { sharedLegacyOperationModules } from "./shared-operations";

// The old-environment pages load only when a v0 target is active, so v1 sessions never download them.
const LegacyRoute = lazy(async () => ({ default: (await import("./legacy-readonly")).LegacyRoute }));

/** Keep the remake shell; adapt old data before any v1 page/workflow mounts. */
export function LegacyReadonlyApp({ children }: { children: ReactNode }) {
  const target = useAdminTarget();
  const path = useRouterState({ select: state => state.matches[state.matches.length - 1].pathname });
  const { profile } = useAdmin();
  const module = path.split("/")[1];
  const shared = (sharedLegacyOperationModules.has(module) || module === "messages") && legacyCanAccess(profile, module);
  return target.version === "v0" && path !== "/sign-out" && !shared
    ? <Suspense fallback={<DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在加载旧环境页面…</p></DeferredLoading>}><LegacyRoute /></Suspense>
    : children;
}
