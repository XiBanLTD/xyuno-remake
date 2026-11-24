// @vitest-environment jsdom
import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ErrorRecovery, RouteAccess } from "@xinyuzhou/admin-ui/admin";
import { GuardedDialog } from "@/components/shared/dialog";

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function mount(page: () => ReactElement) {
  const layout = createRootRoute();
  const index = createRoute({ getParentRoute: () => layout, path: "/", component: page });
  const other = createRoute({ getParentRoute: () => layout, path: "other", component: () => <p>其他页面</p> });
  const history = createMemoryHistory({ initialEntries: ["/"] });
  const router = createRouter({ history, routeTree: layout.addChildren([index, other]), defaultErrorComponent: ErrorRecovery });
  await act(async () => { await router.load(); root.render(<RouterProvider router={router} />); });
  return history;
}

function click(text: string) {
  const button = [...document.querySelectorAll("button")].find(node => node.textContent === text);
  expect(button).toBeDefined();
  return act(async () => { button!.click(); });
}

it("retains edits on cancel, rejects busy navigation, then completes the confirmed navigation", async () => {
  let setBusy!: (v: boolean) => void;
  const history = await mount(() => {
    const [busy, updateBusy] = useState(false);
    setBusy = updateBusy;
    return <GuardedDialog title="编辑" onClose={() => {}} dirty busy={busy}><input defaultValue="草稿" /></GuardedDialog>;
  });
  const leave = () => act(async () => { history.push("/other"); });
  await leave();
  await click("继续编辑");
  expect(document.querySelector("input")?.value).toBe("草稿");
  await act(async () => { setBusy(true); });
  await leave();
  expect(history.location.pathname).toBe("/");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await act(async () => { setBusy(false); });
  await leave();
  await click("放弃修改");
  expect(history.location.pathname).toBe("/other");
});

it("releases a pending navigation when the draft returns to its original value", async () => {
  let restore!: () => void;
  const history = await mount(() => {
    const [dirty, setDirty] = useState(true);
    restore = () => setDirty(false);
    return <GuardedDialog title="编辑" onClose={() => {}} dirty={dirty}>内容</GuardedDialog>;
  });
  await act(async () => { history.push("/other"); });
  expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
  await act(async () => { restore(); });
  expect(history.location.pathname).toBe("/other");
});

it("recovers from a route render error and keeps a denied page unmounted", async () => {
  let failed = true;
  const privatePage = vi.fn(() => <p>私有内容</p>);
  const PrivatePage = privatePage;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await mount(() => {
    if (failed) throw new Error("private diagnostic");
    return <RouteAccess allowed={false}><PrivatePage /></RouteAccess>;
  });
  expect(host.textContent).toContain("页面暂时无法显示");
  expect(host.textContent).not.toContain("private diagnostic");
  failed = false;
  await click("重新加载页面");
  expect(host.textContent).toContain("当前管理身份无权访问此页面");
  expect(privatePage).not.toHaveBeenCalled();
});
