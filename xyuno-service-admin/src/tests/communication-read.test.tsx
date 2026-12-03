// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { AdminClient } from "@/api/client";
import { Manager } from "@/features/communication/page";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));
let host: HTMLDivElement;
let react: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  react = createRoot(host);
  sessionStorage.clear();
  vi.mocked(toast.error).mockClear();
});
afterEach(async () => {
  await act(async () => react.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find(button => button.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
const unavailable = () => Response.json({error:{message:"尚未登记通信配置目录。"}},{status:503});

it("combines concurrent directory failures into one notice and keeps retry outside the detailed error", async () => {
  let capabilities!: (response: Response) => void;
  let failed = true;
  const fetcher = vi.fn(async (path: string) => {
    if (failed && path.endsWith("/capabilities")) return new Promise<Response>(resolve => {capabilities = resolve;});
    if (failed && path.includes("/service-connections/")) return unavailable();
    return Response.json(path.endsWith("/capabilities") ? {} : {items:[],total:0});
  });
  vi.stubGlobal("fetch", fetcher);
  const client = new AdminClient("/platform-api", "session");
  const modelClient = new AdminClient("/api", "session");
  await act(async () => react.render(<Manager actor="admin" client={client} modelClient={modelClient}/>));
  expect(toast.error).not.toHaveBeenCalled();
  await act(async () => capabilities(unavailable()));
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("读取服务配置失败", {
    description:"尚未登记通信配置目录。", id:expect.stringMatching(/^communication:.*:services$/),
  });
  expect(host.textContent).not.toContain("尚未登记通信配置目录");
  expect(host.textContent).not.toContain("服务列表尚未完整读取");
  expect(host.textContent).not.toContain("服务列表暂时无法加载");
  expect(host.textContent).not.toContain("尚未添加服务");
  expect(host.textContent).not.toContain("共 0 条");
  failed = false;
  await click("刷新");
  expect(host.textContent).toContain("尚未添加服务");
  expect(fetcher.mock.calls.filter(([path]) => path.includes("/clients?"))).toHaveLength(2);
  expect(toast.error).toHaveBeenCalledTimes(1);
  // A successful recovery permits a later occurrence to notify again.
  failed = true;
  await click("刷新");
  await act(async () => capabilities(unavailable()));
  expect(toast.error).toHaveBeenCalledTimes(2);
});

it("includes independent Model read failures in the single notice without reporting a false total", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path.includes("model-callers")
    ? Response.json({error:{message:"Model 配置读取失败"}},{status:500})
    : path.endsWith("/capabilities") ? unavailable() : Response.json({items:[],total:0})));
  await act(async () => react.render(<Manager actor="admin" client={new AdminClient("/platform-api","session")} modelClient={new AdminClient("/api","session")}/>));
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("读取服务配置失败", {
    description:"Model 配置读取失败；尚未登记通信配置目录。",id:expect.stringMatching(/^communication:.*:services$/),
  });
  expect(host.textContent).not.toContain("服务列表暂时无法加载");
  expect(host.textContent).not.toContain("共 0 条");
});

it("retains loaded services after a failed refresh while hiding the unverified total", async () => {
  let failed = false;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (failed) return unavailable();
    return Response.json(path.includes("model-callers")
      ? {items:[{id:"model-1",name:"已有模型服务",revision:1,enabled:true,has_credential:true,updated_at:"2026-11-30T00:00:00Z"}]}
      : path.endsWith("/capabilities") ? {} : {items:[],total:0});
  }));
  await act(async () => react.render(<Manager actor="admin" client={new AdminClient("/platform-api","session")} modelClient={new AdminClient("/api","session")}/>));
  expect(host.textContent).toContain("已有模型服务");
  expect(host.textContent).toContain("共 1 条");
  failed = true;
  await click("刷新");
  expect(host.textContent).toContain("已有模型服务");
  expect(host.textContent).not.toContain("共 1 条");
  expect(host.textContent).not.toContain("尚未登记通信配置目录");
  expect(toast.error).toHaveBeenCalledTimes(1);
});
