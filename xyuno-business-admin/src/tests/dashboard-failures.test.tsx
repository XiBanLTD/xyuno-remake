// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { FailureEvents } from "../live/domains/analytics/failure-events";
const state = vi.hoisted(() => ({ role: "admin", request: vi.fn() }));
vi.mock("../live/auth/session", () => ({
  useAdmin: () => ({
    token: "test",
    profile: { role: state.role },
    target: { version: "v1" },
  }),
}));
vi.mock("../live/infra/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../live/infra/api")>()),
  adminRequest: state.request,
}));
vi.mock("@/components/shared/dialog", () => ({
  GuardedDialog: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) => (
    <div>{children}{footer}</div>
  ),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    search,
  }: {
    children: ReactNode;
    search: Record<string, string>;
  }) => <a href={"/accounts?" + new URLSearchParams(search)}>{children}</a>,
}));
test("failure details request exact bounds, feature and pagination; actual record link and close retain caller state", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.request.mockResolvedValue({
    items: [
      {
        id: "event",
        created_at: "2026-01-01T12:00:00Z",
        tenant_id: "ta",
        account_id: "actual-user",
        feature: "session_save",
        error_code: "save_limit_reached",
      },
    ],
    total: 11,
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host),
    close = vi.fn();
  const render = () =>
    root.render(
      <FailureEvents
        filters={{
          error_code: "save_limit_reached",
          tenant_id: "ta",
          failure_feature: "session_save",
        }}
        range="24h"
        period={{ from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }}
        onClose={close}
      />,
    );
  try {
    await act(async () => {
      render();
    });
    const url = new URL("https://test/" + state.request.mock.calls.at(-1)![1]);
    expect(url.searchParams.get("feature")).toBe("session_save");
    expect(url.searchParams.get("from")).toBe("2026-01-01T00:00:00Z");
    expect(Array.from(host.querySelectorAll("dt")).map(node => node.textContent)).toEqual(["错误码", "租户", "时间范围"]);
    expect(host.querySelectorAll("dd")[2]?.textContent).toContain("北京时间");
    expect(host.textContent).toContain("2026/01/01 08:00:00");
    expect(host.textContent).toContain("2026/01/02 08:00:00");
    expect(url.searchParams.get("to")).toBe("2026-01-02T00:00:00Z");
    expect(url.searchParams.get("tenant_id")).toBe("ta");
    expect(host.querySelector("a")?.getAttribute("href")).toBe(
      "/accounts?record=actual-user&tenant_id=ta",
    );
    await act(async () => {
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "下一页")!
        .click();
    });
    expect(
      new URL(
        "https://test/" + state.request.mock.calls.at(-1)![1],
      ).searchParams.get("failure_page"),
    ).toBe("2");
    await act(async () => {
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "返回异常统计")!
        .click();
    });
    expect(close).toHaveBeenCalledOnce();
    state.role = "reviewer";
    await act(async () => {
      render();
    });
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).toContain("actual-user");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    state.role = "admin";
  }
});

test("account state is read on demand and rejects a different tenant", async () => {
  const { FailureAccountStatus } = await import("../live/domains/analytics/failure-events");
  state.request.mockResolvedValue({id:"user", tenant_id:"other", product_status:"active"});
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => { root.render(<FailureAccountStatus account={{account_id:"user", tenant_id:"expected"}} onClose={() => {}} />); });
  expect(state.request.mock.calls.at(-1)?.[1]).toBe("product/accounts/user?tenant_id=expected");
  expect(host.textContent).toContain("账号或租户不匹配");
  expect(host.textContent).not.toContain("当前账号状态：正常");
  await act(async () => root.unmount());
});
