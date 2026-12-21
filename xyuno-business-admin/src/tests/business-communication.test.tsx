// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BusinessCommunication, canManageConnections } from "@/live/domains/system/business-communication";
import { modules } from "@/app/navigation";

const session = vi.hoisted(() => ({ token: "ams-ui-test", profile: { id: "test-admin", role: "superadmin" }, logout: vi.fn() }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => session }));

it("opens the business management page with the signed-in administrator's management session", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const fetch = vi.fn(async () => Response.json({ items: [], environments: [], profiles: [], total: 0 }));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(<BusinessCommunication />));
    expect(host.querySelector("h1")).toBeNull();
    expect(host.querySelector('table[aria-label="服务列表"]')).not.toBeNull();
    for (const path of ["/api/v1/service-connections/clients?", "/api/v1/service-connections/capabilities"])
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining(path),
        expect.objectContaining({ headers: { Authorization: "Bearer ams-ui-test" } }));
    fetch.mockClear();
    session.profile.role = "dealer";
    await act(async () => root.render(<BusinessCommunication />));
    expect(host.textContent).toContain("需要平台超级管理员");
    expect(fetch).not.toHaveBeenCalled();
    expect(canManageConnections(session.profile, session.token)).toBe(false);
    expect(modules.find(m => m.id === "service-connections")).toMatchObject({ group: "系统配置", title: "服务间通信" });
    const switchAccount = [...host.querySelectorAll("button")].find(button => button.textContent === "退出并切换账号")!;
    await act(async () => switchAccount.click());
    expect(session.logout).toHaveBeenCalledOnce();
    session.token = "";
    await act(async () => root.render(<BusinessCommunication />));
    expect(host.textContent).toContain("当前尚未登录");
    expect(host.textContent).toContain("刷新并登录");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    session.profile.role = "superadmin";
    session.token = "ams-ui-test";
    session.logout.mockClear();
    vi.unstubAllGlobals();
  }
});
