// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useParams } from "@tanstack/react-router";
import { expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({ mounted: vi.fn() }));
vi.mock("@/live/infra/target", () => ({ useAdminTarget: () => ({ id: "old-local", version: "v0" }), getActiveTarget: () => ({ id: "old-local" }), getTargetEpoch: () => 0 }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "old-token", profile: { role: "superadmin" } }) }));
vi.mock("@/live/infra/list-read", () => ({ useListRead: () => ({ data: undefined, loading: false, error: "" }) }));
vi.mock("@/live/domains/support/ticket-events", () => ({ useTicketEvents: () => undefined, TicketRealtimeStatus: () => null }));
vi.mock("@/lib/table-columns", () => ({ useTableColumns: () => ({ visibleColumns: [], sizing: {}, editor: null }) }));
import { LegacyReadonlyApp } from "@/live/compat/v0/legacy-readonly";

test.each(["accounts", "reviews"])("v0 navigation from cdk to %s keeps the gate aligned with committed route matches", async destination => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.mounted.mockClear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const rootRoute = createRootRoute({ component: () => <LegacyReadonlyApp><Outlet /></LegacyReadonlyApp> });
  const moduleRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "$module",
    beforeLoad: ({ params }) => params.module === destination ? pending : undefined,
    component: () => {
      const { module } = useParams({ strict: false });
      state.mounted(module);
      return <p>共享页面 {module}</p>;
    },
  });
  const router = createRouter({ routeTree: rootRoute.addChildren([moduleRoute]), history: createMemoryHistory({ initialEntries: ["/cdk"] }), defaultPendingMs: Infinity });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { await router.load(); root.render(<RouterProvider router={router} />); });
    expect(state.mounted).not.toHaveBeenCalled();
    let navigation!: Promise<void>;
    await act(async () => { navigation = router.navigate({ to: "/$module", params: { module: destination } }); });
    expect(router.state.location.pathname).toBe(`/${destination}`);
    expect(router.state.matches.at(-1)?.pathname).toBe("/cdk");
    expect(state.mounted).not.toHaveBeenCalled();
    await act(async () => { release(); await navigation; });
    expect(host.textContent).toContain(`共享页面 ${destination}`);
    expect(state.mounted.mock.calls.every(([module]) => module === destination)).toBe(true);
  } finally {
    release();
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});
