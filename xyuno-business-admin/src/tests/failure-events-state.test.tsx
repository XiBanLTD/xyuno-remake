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
  GuardedDialog: ({
    children,
    footer,
  }: {
    children: ReactNode;
    footer?: ReactNode;
  }) => (
    <div>
      {children}
      {footer}
    </div>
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
test("failed pages never show previous records or a false zero total, and can return", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.request
    .mockReset()
    .mockResolvedValueOnce({
      items: [{ id: "e", account_id: "visible-user" }],
      total: 11,
    })
    .mockRejectedValueOnce(new Error("读取失败"))
    .mockResolvedValueOnce({ items: [], total: 0 });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <FailureEvents
          filters={{ error_code: "failed_".repeat(40) }}
          range="3d"
          onClose={() => {}}
        />,
      ),
    );
    expect(host.textContent).toContain("visible-user");
    expect(host.textContent).toContain("最近 3 天");
    expect(host.querySelectorAll("dd")[0]?.textContent).toBe(
      "failed_".repeat(40),
    );
    expect(host.querySelectorAll("dd")[1]?.textContent).toBe("当前授权范围");
    await act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "下一页")!
        .click(),
    );
    expect(host.textContent).not.toContain("visible-user");
    expect(host.textContent).not.toContain("共 0");
    expect(host.textContent).toContain("未能加载业务异常明细");
    await act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "返回上页")!
        .click(),
    );
    expect(host.textContent).toContain("所选条件下暂无匹配的业务异常");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("changing conditions resets the page and hides unrelated records", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.request
    .mockReset()
    .mockResolvedValueOnce({
      items: [{ id: "old", account_id: "old-query-user" }],
      total: 11,
    })
    .mockResolvedValueOnce({
      items: [{ id: "old2", account_id: "old-page-user" }],
      total: 11,
    })
    .mockRejectedValueOnce(new Error("new query failure"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (code: string) =>
    root.render(
      <FailureEvents
        filters={{ error_code: code }}
        range="24h"
        onClose={() => {}}
      />,
    );
  try {
    await act(async () => render("query-a"));
    await act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "下一页")!
        .click(),
    );
    await act(async () => render("query-b"));
    const params = new URL(
      "https://test/" + state.request.mock.calls.at(-1)![1],
    ).searchParams;
    expect(params.get("failure_page")).toBe("1");
    expect(params.get("error_code")).toBe("query-b");
    expect(host.textContent).not.toContain("old-page-user");
    expect(host.textContent).not.toContain("old-query-user");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("403 retry clears retained records and missing totals never become zero", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.request
    .mockReset()
    .mockRejectedValueOnce(new Error("temporary"))
    .mockResolvedValueOnce({ items: [{ id: "e", account_id: "private-user" }] })
    .mockRejectedValue(Object.assign(new Error("forbidden"), { status: 403 }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (code: string) =>
    root.render(
      <FailureEvents
        filters={{ error_code: code }}
        range="24h"
        onClose={() => {}}
      />,
    );
  try {
    await act(async () => render("permission-case"));
    await act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "重试")!
        .click(),
    );
    expect(host.textContent).toContain("private-user");
    expect(host.textContent).not.toContain("共 0");
    await act(async () => render("other-case"));
    await act(async () => render("permission-case"));
    expect(host.textContent).not.toContain("private-user");
    expect(host.textContent).toContain("未能加载业务异常明细");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("direct URL pages survive initial read and controlled page navigation", async () => {
  state.request.mockReset().mockResolvedValue({items:[],total:100});
  const host = document.createElement("div"), root = createRoot(host);
  const onPageChange = vi.fn();
  const render = (page:string) => root.render(<FailureEvents filters={{error_code:"direct",failure_page:page,failure_from:"2026-01-01T00:00:00Z",failure_to:"2026-01-02T00:00:00Z"}} range="24h" onPageChange={onPageChange} onClose={() => {}} />);
  try {
    await act(async () => render("3"));
    expect(new URL("https://test/"+state.request.mock.calls.at(-1)![1]).searchParams.get("failure_page")).toBe("3");
    await act(async () => { Array.from(host.querySelectorAll("button")).find(button => button.textContent === "下一页")!.click(); });
    expect(onPageChange).toHaveBeenCalledWith(4);
    await act(async () => render("4"));
    const params = new URL("https://test/"+state.request.mock.calls.at(-1)![1]).searchParams;
    expect(params.get("failure_page")).toBe("4");
    expect(params.get("from")).toBe("2026-01-01T00:00:00Z");
  } finally { await act(async () => root.unmount()); }
});
