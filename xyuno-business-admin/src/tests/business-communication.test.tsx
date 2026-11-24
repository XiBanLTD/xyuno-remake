// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BusinessCommunication, canManageConnections } from "@/live/business-communication";
import { visibleModules } from "@/app/navigation";

const session = vi.hoisted(() => ({ token: "ams-ui-test", profile: { id: "test-admin", role: "superadmin" } }));
vi.mock("@/live/session", () => ({ useAdmin: () => session }));

it("opens the business management page with the signed-in administrator's management session", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const fetch = vi.fn(async () => Response.json({ items: [], environments: [], profiles: [], total: 0 }));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(<BusinessCommunication />));
    expect(host.textContent).toContain("服务间通信");
    for (const path of ["/api/service-connections?", "/api/service-connections/catalog"])
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining(path),
        expect.objectContaining({ headers: { Authorization: "Bearer ams-ui-test" } }));
    fetch.mockClear();
    session.profile.role = "dealer";
    await act(async () => root.render(<BusinessCommunication />));
    expect(host.textContent).toContain("需要平台超级管理员");
    expect(fetch).not.toHaveBeenCalled();
    expect(visibleModules(canManageConnections(session.profile, session.token)).some(m => m.id === "service-connections")).toBe(false);
  } finally {
    await act(async () => root.unmount());
    session.profile.role = "superadmin";
    vi.unstubAllGlobals();
  }
});
