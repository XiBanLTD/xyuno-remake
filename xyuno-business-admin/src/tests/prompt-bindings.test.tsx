// @vitest-environment jsdom
import "./ui-controls";
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PromptBindingsPage } from "../live/domains/prompts/bindings-page";
import { bindingForm, unbindForm } from "../live/domains/prompts/binding-forms";
import { supportsReplay } from "../live/shared/forms/replay";
import { modules } from "../app/navigation";
import { canSeeV1Module } from "../app/support-access";
vi.mock("../live/auth/session", () => ({ useAdmin: () => ({ token: "operator", profile: { id: "root", role: "superadmin" }, target: { version: "v1" } }) }));
let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("crypto", webcrypto); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const button = (label: string, index = 0) => { const found = [...document.querySelectorAll("button")].filter(item => item.textContent === label); expect(found[index], label).toBeDefined(); return found[index]; };
const bindings = { purposes: ["role", "support"], items: [
  { purpose: "support", tenant_id: "", prompt_id: "prompt_a", version: 2, checksum: "a".repeat(64), revision: 3, updated_by: "root", updated_at: "2026-12-30T00:00:00Z", length: 120 },
  { purpose: "agent", tenant_id: "tenant-a", prompt_id: "prompt_b", version: 1, checksum: "b".repeat(64), revision: 1, updated_by: "op", updated_at: "2026-12-30T00:00:00Z", length: 80 },
], history: [{ id: "1", purpose: "support", tenant_id: "", action: "bind", prompt_id: "prompt_a", version: 2, revision: 3, actor_id: "root", created_at: "2026-12-30T00:00:00Z" }] };
test("用途绑定：导航在提示词管理下，与提示词方案同一套可见规则，写入走重放登记", () => {
  expect(modules.find(item => item.id === "prompt-bindings")).toMatchObject({ title: "用途绑定", group: "提示词管理" });
  expect(canSeeV1Module({ role: "superadmin" }, "prompt-bindings")).toBe(true);
  expect(canSeeV1Module({ role: "dealer", tenant_id: "tenant-a" }, "prompt-bindings")).toBe(true);
  expect(canSeeV1Module({ role: "admin", tenant_id: "tenant-a" }, "prompt-bindings")).toBe(false);
  expect(canSeeV1Module({ role: "admin", tenant_id: "tenant-a", permissions: ["product.prompt.manage"] }, "prompt-bindings")).toBe(true);
  expect(supportsReplay("POST", "product/prompt-bindings")).toBe(true);
});
test("绑定表单：带当前版本，必填项，超级管理员可指定租户，解绑带版本与范围", () => {
  const fresh = bindingForm("support");
  expect(fresh.fields.map(item => item.key)).toEqual(["purpose", "prompt_id", "version", "content"]);
  expect(fresh.body({ ...fresh.initial, prompt_id: " prompt_a ", version: "2", content: "模板" })).toEqual({ action: "bind", purpose: "support", revision: 0, prompt_id: "prompt_a", version: 2, content: "模板" });
  expect(() => fresh.body({ ...fresh.initial, version: "2", content: "x" })).toThrow(/方案编号/);
  expect(() => fresh.body({ ...fresh.initial, prompt_id: "p", version: "0", content: "x" })).toThrow(/版本号/);
  expect(() => fresh.body({ ...fresh.initial, prompt_id: "p", version: "1", content: "  " })).toThrow(/模板文本/);
  const swap = bindingForm("support", bindings.items[0], []);
  expect(swap.fields.map(item => item.key)).toContain("tenant_id");
  expect(swap.body({ ...swap.initial, content: "新模板" })).toEqual({ action: "bind", purpose: "support", revision: 3, tenant_id: "", prompt_id: "prompt_a", version: 2, content: "新模板" });
  expect(unbindForm(bindings.items[1]).body({})).toEqual({ action: "unbind", purpose: "agent", revision: 1, tenant_id: "tenant-a" });
  expect(unbindForm(bindings.items[0]).body({})).toEqual({ action: "unbind", purpose: "support", revision: 3 });
});
test("用途绑定页：列出范围、方案与版本、最近变更；解绑要确认，版本冲突要求刷新", async () => {
  const fetched = vi.fn<typeof fetch>(async (_input, init) => init?.method === "POST" ? Response.json({ code: "revision_conflict", error: "绑定已更新，请重新读取。" }, { status: 409 }) : Response.json(bindings));
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<PromptBindingsPage />));
  for (const expected of ["客服小助手模板", "Agent 状态栏模板", "全部租户", "租户 tenant-a", "prompt_a · v2", "120", "最近变更"]) expect(host.textContent, expected).toContain(expected);
  await act(async () => button("解绑").click());
  expect(document.body.textContent).toContain("恢复使用内置模板");
  const submit = [...document.querySelectorAll("button")].find(item => item.getAttribute("form") === "live-action")!;
  await act(async () => submit.click());
  expect(document.body.textContent).toContain("请确认本次解绑操作");
  await act(async () => submit.click());
  const post = fetched.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(String(post[0])).toContain("/product/prompt-bindings");
  expect(post[1]).toMatchObject({ headers: { "Idempotency-Key": expect.any(String) } });
  expect(JSON.parse(String(post[1]?.body))).toEqual({ action: "unbind", purpose: "support", revision: 3 });
  expect(document.body.textContent).toContain("记录状态发生冲突");
});
