// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { AuditGuardrailSettings } from "@/live/security-audit-guardrails";
import { ApiError } from "@/live/infra/api";

const state = vi.hoisted(() => ({version: "v1", role: "superadmin", request: vi.fn()}));
vi.mock("@/live/auth/session", () => ({
  useAdmin: () => ({token: "fixture", target: {version: state.version}, profile: {role: state.role}}),
}));
vi.mock("@/live/infra/api", async original => ({...(await original<object>()), adminRequest: state.request}));

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(
  item => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === label,
)!;
const click = async (label: string) => act(async () => button(label).click());
async function fill(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const type = input instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(type.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", {bubbles: true}));
  });
}

test("only superadmins on v1 can open the guardrail editor", async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    for (const [version, role] of [["v1", "admin"], ["v0", "superadmin"]]) {
      state.version = version;
      state.role = role;
      await act(async () => root.render(<AuditGuardrailSettings />));
      expect(host.textContent).toBe("");
    }
    expect(state.request).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("edit and rollback carry the current revision, and an uncertain write is verified by GET", async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  state.version = "v1";
  state.role = "superadmin";
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const scope = {tenant_id: "tenant-a", policy_ref: "model-guard", channel: "direct", scene: "private_chat", direction: "input"};
  const first = {...scope, revision: 1, mode: "observe", timeout_ms: 4000, requests_per_minute: 50, actor_id: "root", reason: "初始策略"};
  const second = {...first, revision: 2, timeout_ms: 5000, reason: "调整超时"};
  const rolled = {...first, revision: 3, reason: "恢复上一个设置", rollback_revision: 1};
  state.request.mockReset().mockResolvedValueOnce({items:[first]})
    .mockRejectedValueOnce(new ApiError("网络暂不可用", 0, "network_error", {}, true))
    .mockResolvedValueOnce({items:[second, first]})
    .mockResolvedValueOnce(rolled);
  try {
    await act(async () => root.render(<AuditGuardrailSettings />));
    const [tenant, policy] = host.querySelectorAll<HTMLInputElement>("input");
    await fill(tenant, "tenant-a");
    await fill(policy, "model-guard");
    await click("查询策略");
    expect(state.request.mock.calls[0][1]).toBe("product/security-audit/guardrail-policies?" + new URLSearchParams(scope));
    expect(host.textContent).not.toContain("仅显示最近");
    await click("编辑策略");
    await fill(document.getElementById("guardrail-reason") as HTMLTextAreaElement, "未保存");
    await click("取消");
    expect(document.body.textContent).toContain("有未保存的修改");
    await click("继续编辑");
    expect((document.getElementById("guardrail-reason") as HTMLTextAreaElement).value).toBe("未保存");
    await fill(document.getElementById("guardrail-timeout") as HTMLInputElement, "5000");
    await fill(document.getElementById("guardrail-reason") as HTMLTextAreaElement, "调整超时");
    await click("保存策略");
    expect(state.request.mock.calls[1].slice(2)).toEqual(["PATCH", {...scope, revision: 1, reason: "调整超时", mode: "observe", timeout_ms: 5000, requests_per_minute: 50}]);
    expect(button("取消").disabled).toBe(true);
    await click("核实策略版本");
    expect(state.request.mock.calls[2]).toEqual(state.request.mock.calls[0]);
    expect(host.textContent).toContain("2（当前）");
    await click("回退到第 1 版");
    await fill(document.getElementById("guardrail-reason") as HTMLTextAreaElement, "恢复上一个设置");
    await click("确认回退");
    expect(state.request.mock.calls[3].slice(1)).toEqual(["product/security-audit/guardrail-policies/rollback", "POST",
      {...scope, revision: 2, target_revision: 1, reason: "恢复上一个设置"}]);
    expect(host.textContent).toContain("3（当前）");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
test("the version list says when older versions were left out of the latest 100", async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  state.version = "v1";
  state.role = "superadmin";
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const version = (revision: number) => ({tenant_id: "tenant-a", policy_ref: "model-guard", channel: "direct", scene: "private_chat", direction: "input",
    revision, mode: "observe", timeout_ms: 4000, requests_per_minute: 50, actor_id: "root", reason: "批量", changed_at: "2026-12-28T00:00:00Z"});
  const search = async () => {
    await act(async () => root.render(<AuditGuardrailSettings />));
    const [tenant, policy] = host.querySelectorAll<HTMLInputElement>("input");
    await fill(tenant, "tenant-a");
    await fill(policy, "model-guard");
    await click("查询策略");
  };
  try {
    state.request.mockReset().mockResolvedValueOnce({items: [version(101), version(100)], has_more: true});
    await search();
    expect(host.textContent).toContain("仅显示最近 2 条策略版本，更早的记录未列出。");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
