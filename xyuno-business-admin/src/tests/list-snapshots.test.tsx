// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { invalidateReadSnapshots, ReadSnapshots, readSnapshotGeneration } from "@xinyuzhou/admin-ui";
import { useResourceRead } from "../live/infra/resource";

const { request, identity } = vi.hoisted(() => ({ request: vi.fn(), identity: { token: "snapshot-alice" } }));
vi.mock("../live/infra/api", async original => ({ ...await original<typeof import("../live/infra/api")>(), adminRequest: request }));
vi.mock("../live/auth/session", () => ({ useAdmin: () => identity }));

function List({ path }: { path: string }) {
  const read = useResourceRead(path);
  return <div data-loading={read.loading}>{read.error || JSON.stringify(read.data?.items)}</div>;
}

test("列表重访先显示快照并重新请求；新筛选、身份与权限失败不串用数据", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  let reject!: (e: Error) => void;
  const render = (path: string) => act(async () => root.render(<List path={path} />));
  try {
    request.mockResolvedValueOnce({ items: ["A"] });
    await render("snapshot-records?page=1");
    await act(async () => root.render(null));
    request.mockReturnValueOnce(new Promise((_, no) => { reject = no; }));
    await render("snapshot-records?page=1");
    expect(host.textContent).toBe('["A"]');
    expect(host.firstElementChild?.getAttribute("data-loading")).toBe("true");
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => reject(Object.assign(new Error("无权访问"), { status: 403 })));
    expect(host.textContent).toBe("无权访问");
    request.mockReturnValue(new Promise(() => {}));
    await render("snapshot-records?page=2");
    expect(host.textContent).toBe("");
    await render("snapshot-records?page=1");
    expect(host.textContent).toBe("");
    identity.token = "snapshot-bob";
    await render("snapshot-records?page=1");
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

test("快照限时有效，写请求失效后旧读不能回填", () => {
  vi.useFakeTimers();
  const snapshots = new ReadSnapshots<string>();
  try {
    snapshots.set("page=1", "A");
    expect(snapshots.get("page=2")).toBeUndefined();
    expect(snapshots.get("page=1")).toBe("A");
    vi.advanceTimersByTime(30_000);
    expect(snapshots.get("page=1")).toBeUndefined();
    snapshots.set("page=1", "A");
    const started = readSnapshotGeneration();
    invalidateReadSnapshots();
    snapshots.set("page=1", "old response", started);
    expect(snapshots.get("page=1")).toBeUndefined();
  } finally { vi.useRealTimers(); }
});
