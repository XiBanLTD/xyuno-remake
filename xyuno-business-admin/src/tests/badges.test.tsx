// @vitest-environment jsdom
import "./ui-controls";
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BadgesPage } from "../live/domains/content/badges-page";
import { badgeDeleteForm, badgeForm, badgeHolderForm } from "../live/domains/content/badge-forms";
import { supportsReplay } from "../live/shared/forms/replay";
import { modules } from "../app/navigation";
import { canSeeV1Module } from "../app/support-access";
vi.mock("../live/auth/session", () => ({ useAdmin: () => ({ token: "operator", profile: { id: "root", role: "superadmin" }, target: { version: "v1" } }) }));
let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("crypto", webcrypto); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const button = (label: string, index = 0) => { const found = [...document.querySelectorAll("button")].filter(item => item.textContent === label); expect(found[index], label).toBeDefined(); return found[index]; };
const control = (label: string) => (document.querySelector(`input[aria-label="${label}"]`) ?? [...document.querySelectorAll("label")].find(item => item.textContent?.startsWith(label))!.querySelector("input,textarea,select")) as HTMLInputElement;
async function edit(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const badges = { items: [
  { id: "badge_1", tenant_id: null, name: "先锋", icon: "star", color: "gold", revision: 3, created_by: "root", created_at: "2026-12-30T00:00:00Z", owned: false, holders: 4 },
  { id: "badge_2", tenant_id: "tenant-a", name: "专属", icon: "gem", color: "mint", revision: 1, created_by: "op", created_at: "2026-12-30T00:00:00Z", owned: true, holders: 0 },
], target: null };
test("徽章：导航、权限可见、写入走重放登记", () => {
  expect(modules.find(item => item.id === "badges")).toMatchObject({ title: "徽章", group: "内容管理" });
  expect(canSeeV1Module({ role: "superadmin" }, "badges")).toBe(true);
  expect(canSeeV1Module({ role: "admin" }, "badges")).toBe(false);
  expect(canSeeV1Module({ role: "admin", permissions: ["product.badge.manage"] }, "badges")).toBe(true);
  expect(canSeeV1Module({ role: "admin", capabilities: ["product.badge.manage"] }, "badges")).toBe(true);
  expect(supportsReplay("POST", "product/badges")).toBe(true);
});
test("徽章表单：名称长度、带版本、发放与收回带账号", () => {
  const fresh = badgeForm();
  expect(fresh.body({ ...fresh.initial, name: "新徽章" })).toEqual({ action: "create", name: "新徽章", icon: "star", color: "gold" });
  for (const bad of ["", "   ", "十三个字十三个字十三个字十三"]) expect(() => fresh.body({ ...fresh.initial, name: bad }), bad).toThrow(/1 至 12 字/);
  const edit = badgeForm(badges.items[0]);
  expect(edit.requireChange).toBe(true);
  expect(edit.body({ ...edit.initial, color: "blue" })).toEqual({ action: "edit", id: "badge_1", revision: 3, name: "先锋", icon: "star", color: "blue" });
  expect(badgeDeleteForm(badges.items[0]).body({})).toEqual({ action: "delete", id: "badge_1", revision: 3 });
  const give = badgeHolderForm(badges.items[0], true);
  expect(give.body({ account_id: " acc_1 " })).toEqual({ action: "grant", id: "badge_1", revision: 3, account_id: "acc_1" });
  expect(() => give.body({ account_id: " " })).toThrow(/账号 UID/);
  expect(badgeHolderForm(badges.items[0], false).body({ account_id: "acc_1" })).toMatchObject({ action: "revoke" });
});
test("徽章页：列出徽章与持有人数，按账号查看持有，发放带版本与重放键，版本冲突要求刷新", async () => {
  const fetched = vi.fn<typeof fetch>(async (input, init) => {
    if (init?.method === "POST") return Response.json({ code: "revision_conflict", error: "标签已更新，请重新读取。" }, { status: 409 });
    return Response.json(String(input).includes("account_id=acc_9") ? { ...badges, target: { id: "acc_9", tenant_id: "tenant-a", name: "玩家九" }, items: [{ ...badges.items[0], owned: true }] } : badges);
  });
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<BadgesPage />));
  for (const expected of ["先锋", "专属", "星星", "宝石", "金色", "薄荷绿", "全部租户", "租户 tenant-a", "4"]) expect(host.textContent, expected).toContain(expected);
  await edit(control("按账号查看持有"), "acc_9");
  await act(async () => button("查看").click());
  expect(fetched.mock.calls.some(([input]) => String(input).includes("/product/badges?account_id=acc_9"))).toBe(true);
  expect(host.textContent).toContain("账号 acc_9（玩家九）");
  expect(host.textContent).toContain("已持有");
  await act(async () => button("发放").click());
  expect(button("发放", 1).disabled ?? false).toBe(false);
  await edit(control("账号 UID"), "acc_1");
  await act(async () => button("关闭").click());
  expect(document.body.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
  await act(async () => button("继续编辑").click());
  expect(control("账号 UID").value).toBe("acc_1");
  const submit = [...document.querySelectorAll("button")].find(item => item.getAttribute("form") === "live-action")!;
  await act(async () => submit.click());
  const post = fetched.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(String(post[0])).toContain("/product/badges");
  expect(post[1]).toMatchObject({ headers: { "Idempotency-Key": expect.any(String) } });
  expect(JSON.parse(String(post[1]?.body))).toEqual({ action: "grant", id: "badge_1", revision: 3, account_id: "acc_1" });
  expect(document.body.textContent).toContain("记录状态发生冲突");
});
