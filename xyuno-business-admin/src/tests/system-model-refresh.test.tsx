// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useResourceRead } from "../live/infra/resource";

const {request, identity} = vi.hoisted(() => ({ request: vi.fn(), identity: {token: "alice"} }));
vi.mock("../live/infra/api", async original => ({...await original<typeof import("../live/infra/api")>(), adminRequest: request}));
vi.mock("../live/auth/session", () => ({useAdmin: () => identity}));

function View({path}: {path: string}) {
  const {data,loading,error,refresh} = useResourceRead(path);
  return <><button onClick={refresh} disabled={loading}>刷新</button>{error && <p role="alert">{error}</p>}
    {data && <table><tbody><tr><td>{String(data.model)}</td></tr></tbody></table>}</>;
}

it("刷新保留同一张表；错误、凭据切换和过期响应各自处理", async () => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host = document.createElement("div");
  const root = createRoot(host);
  const pending = () => {
    let resolve!: (data: {model: string}) => void;
    let reject!: (error: Error) => void;
    request.mockReturnValueOnce(new Promise<{model:string}>((yes,no) => { resolve=yes; reject=no; }));
    return {resolve, reject};
  };
  const refresh = () => act(async () => host.querySelector("button")!.click());
  const render = (path:string) => act(async () => root.render(<View path={path} />));
  try {
    request.mockResolvedValueOnce({model:"A"});
    await render("prices");
    const table = host.querySelector("table");
    expect(table?.textContent).toBe("A");
    const update = pending();
    await refresh();
    expect(host.querySelector("table")).toBe(table);
    await act(async () => update.reject(Object.assign(new Error("服务暂不可用"),{status:503})));
    expect(host.querySelector("table")).toBe(table);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("服务暂不可用");
    const stale = pending();
    await refresh();
    const next = pending();
    await render("summary");
    expect(host.querySelector("table")).toBeNull();
    await act(async () => next.resolve({model:"B"}));
    await act(async () => stale.resolve({model:"outdated"}));
    expect(host.querySelector("table")?.textContent).toBe("B");
    identity.token = "bob";
    const denied = pending();
    await render("summary");
    expect(host.querySelector("table")).toBeNull();
    await act(async () => denied.reject(Object.assign(new Error("禁止访问"),{status:403})));
    expect(host.querySelector("table")).toBeNull();
    expect(request).toHaveBeenCalledTimes(5);
  } finally {
    await act(async () => root.unmount());
  }
});
