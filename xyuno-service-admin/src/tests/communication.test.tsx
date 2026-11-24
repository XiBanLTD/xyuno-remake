import '../../../xyuno-business-admin/src/tests/ui-controls'
/// <reference lib="es2023.array" />
// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { AdminClient } from "@/api/client";
import { canAccessModule, modules } from "@/app/modules";
import { Manager } from "@/features/communication/page";
import { ServiceConnections } from "../../../xyuno-backend/services/service-admin-server/src/business/service-connections";
import { validateCatalog } from "../../../xyuno-backend/services/service-admin-server/src/business/connection-profiles";
import type {
  Connection,
  SavedRequest,
} from "../../../xyuno-backend/services/service-admin-server/src/ports/service-connections";

let react: Root;
let host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  react = createRoot(host);
  sessionStorage.clear();
});
afterEach(async () => {
  await act(async () => react.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function click(text: string) {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === text,
  );
  expect(button).toBeDefined();
  return act(async () => button!.click());
}
it("limits communication routes to live superadmin sessions", () => {
  const module = modules.find((m) => m.id === "service-connections")!;
  expect(canAccessModule(module, false, "superadmin")).toBe(true);
  expect(canAccessModule(module, true, "superadmin")).toBe(false);
  expect(canAccessModule(module, false, "dealer")).toBe(false);
});

it("recovers the persisted actor-scoped key after reload and opens the original backend draft without sending it again", async () => {
  const nodeIds = ["caller1", "receiver1"];
  const catalog = validateCatalog({
    nodes: nodeIds.map((node_id, i) => ({
      node_id,
      environment: "dev",
      fingerprint256: String(i + 1).repeat(64),
    })),
    profiles: [
      {
        profile_id: "internal-v1",
        label: "开发",
        environment: "dev",
        direction: "business-to-client",
        endpoint_refs: ["peer"],
        timeout_profile_ref: "default",
        bindings: nodeIds.map((node_id, i) => ({
          node_id,
          role: i ? "receiver" : "caller",
          certificate_ref: "cert1",
          trust_ref: "trust1",
          credential_ref: "key-ref",
        })),
      },
    ],
  });
  const connections = new Map<string, Connection>();
  const requests = new Map<string, SavedRequest>();
  const service = new ServiceConnections(catalog, {
    list: async () => [...connections.values()],
    transaction: (fn) =>
      fn({
        online: async () => [],
        environment: async (id) =>
          [...connections.values()].filter((c) => c.environment === id),
        denied: async () => {},
        heartbeat: async () => {},
        authorized: async () => true,
        get: async (id) => connections.get(id),
        save: async (c) => {
          connections.set(c.id, c);
        },
        request: async (...scope) => requests.get(JSON.stringify(scope)),
        record: async (actor, env, kind, key, value) => {
          requests.set(JSON.stringify([actor, env, kind, key]), value);
        },
      }),
  });
  const fetcher = vi.fn(async (input: string, options: RequestInit) => {
    const u = new URL(input, "https://admin.example");
    const path = u.pathname
      .replace("/platform-api/service-connections", "")
      .split("/")
      .filter(Boolean);
    const key = new Headers(options.headers).get("Idempotency-Key");
    if (options.method === "POST") {
      await service.write("admin", path, JSON.parse(String(options.body)), key);
      throw new TypeError("response lost");
    }
    const result = await service.read("admin", path, u.searchParams, key);
    return new Response(JSON.stringify(result));
  });
  vi.stubGlobal("fetch", fetcher);
  const client = new AdminClient("/platform-api", "test-managed-session");
  await act(async () =>
    react.render(<Manager actor="admin" client={client} />),
  );
  expect(
    document.querySelector('option[value="discarding"]')?.textContent,
  ).toBe("正在清理暂存配置");
  await click("登记连接");
  async function edit(label: string, value: string) {
    const wrapper = [
      ...document.querySelectorAll('[role="dialog"] label'),
    ].find((l) => l.firstElementChild?.textContent === label)!;
    const field = wrapper.querySelector("input,textarea,select")!;
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    )!.set!;
    await act(async () => {
      setter.call(field, value);
      field.dispatchEvent(
        new Event(field.tagName === "SELECT" ? "change" : "input", {
          bubbles: true,
        }),
      );
    });
  }
  await edit("环境", "dev");
  await edit("连接名称", "测试连接 A");
  await edit("登记的端点、节点与材料组合", "internal-v1");
  await edit("变更原因", "登记");
  await click("保存草稿");
  expect(requests.size).toBe(1);
  expect(
    document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!
      .disabled,
  ).toBe(true);
  await act(async () => react.unmount());
  react = createRoot(host);
  await act(async () =>
    react.render(<Manager actor="admin" client={client} />),
  );
  expect(document.body.textContent).toContain("核实原通信请求");
  await click("查询原请求");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(
    sessionStorage.getItem("service-connections:request:admin"),
  ).toBeNull();
  await click("审计");
  expect(
    document.querySelector('option[value="transition"]')?.textContent,
  ).toBe("阶段变化");
  expect(
    document.querySelector('option[value="discard-prepared"]')?.textContent,
  ).toBe("清理暂存配置");
  await click("配置版本");
  expect(document.body.textContent).toContain("执行节点未就绪");
  expect(
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "测试连接",
    )?.disabled,
  ).toBe(true);
  expect(
    fetcher.mock.calls.filter(([, options]) => options.method === "POST"),
  ).toHaveLength(1);
});
