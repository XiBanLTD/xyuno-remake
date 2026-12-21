import './ui-controls'
// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PersonalProfile } from "@/live/auth/personal-profile";

const { setProfile, passwordSaved, logout } = vi.hoisted(() => ({ setProfile: vi.fn(), passwordSaved: vi.fn(), logout: vi.fn() }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "test-session", loginMethod: "password", setProfile, passwordSaved, logout }) }));
let host: HTMLDivElement, root: Root;
const initial = { id: "account-a", revision: 2, name: "运营人员", username: "staff", email: "old@example.test", avatar: null,
  phone: null, phone_masked: "+86 139****0001", role: "dealer", password_enabled: true, phone_verified: false, last_login_at: "2026-01-01T16:30:00Z" };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function Harness() {
  const [open, setOpen] = useState(false);
  return <><button onClick={() => setOpen(true)}>编辑个人资料</button>{open && <PersonalProfile close={() => setOpen(false)} />}</>;
}
const open = async () => { await act(async () => root.render(<Harness />)); await click("编辑个人资料"); };
async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(b => b.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
const field = (label: string) => [...document.querySelectorAll("label")].find(l => l.textContent === label)!.control as HTMLInputElement;
async function edit(label: string, text: string) {
  const input = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
test("profile normalizes the real draft, preserves edits on cancel, reloads on reopen and shows the single masked legacy number", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.endsWith("/config") ? { methods: { sms: true } } : initial)));
  await open();
  await edit("用户名", "STAFF");
  await click("取消");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await click("编辑个人资料");
  await edit("邮箱", "draft@example.test");
  await click("取消"); await click("继续编辑");
  expect(field("邮箱").value).toBe("draft@example.test");
  await click("取消"); await click("放弃修改"); await click("编辑个人资料");
  expect(field("邮箱").value).toBe(initial.email);
  expect(field("手机号").placeholder).toBe(initial.phone_masked);
  expect(document.querySelectorAll('input[type="tel"]')).toHaveLength(1);
  expect(document.querySelector('input[type="file"]')?.hasAttribute("hidden")).toBe(true);
  const picker = vi.spyOn(document.querySelector<HTMLInputElement>('input[type="file"]')!, "click");
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="上传头像"]')!.click());
  expect(picker).toHaveBeenCalledOnce();
});
test("profile saves and clears its login number without fetching SMS configuration", async () => {
  let profile = { ...initial, phone: null as string | null, phone_masked: "" };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v1/admin-auth/profile");
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      profile = { ...profile, phone: body.phone || null, revision: profile.revision + 1 };
    }
    return Response.json(profile);
  }));
  await open();
  await edit("手机号", "invalid");
  expect(field("手机号").validity.patternMismatch).toBe(true);
  await edit("手机号", "13800001234");
  await click("取消"); await click("继续编辑");
  expect(field("手机号").value).toBe("13800001234");
  await click("保存"); await click("编辑个人资料");
  expect(field("手机号").value).toBe("+8613800001234");
  await edit("手机号", ""); await click("保存"); await click("编辑个人资料");
  expect(field("手机号").value).toBe("");
  expect(writes).toEqual([{ revision: 2, phone: "+8613800001234" }, { revision: 3, phone: "" }]);
});
test("only the changed display name is saved and no read-only account panel appears", async () => {
  const writes: unknown[] = [];
  let profile = initial;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      profile = { ...profile, name: body.name, revision: profile.revision + 1 };
    }
    return Response.json(profile);
  }));
  await open();
  expect(document.body.textContent).not.toContain("账号与登录信息");
  expect(document.body.textContent).not.toContain("手机号验证");
  await click("取消");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await click("编辑个人资料");
  await edit("显示名称", "  运行值班  ");
  await click("保存"); await click("编辑个人资料");
  expect(writes).toEqual([{ revision: 2, name: "运行值班" }]);
  expect(field("显示名称").value).toBe("运行值班");
  expect(field("用户名").value).toBe("staff");
});
test("saving sends only changed fields, locks an unknown result and reconciles without a second write", async () => {
  let committed = false;
  const writes: unknown[] = [];
  const saved = { ...initial, email: null, username: "updated", revision: 3 };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/config")) return Response.json({ methods: { sms: false } });
    expect(url).toBe("/api/v1/admin-auth/profile");
    if (init.method === "POST") {
      writes.push(JSON.parse(String(init.body))); committed = true;
      throw new TypeError("connection lost after commit");
    }
    return Response.json(committed ? saved : initial);
  }));
  await open();
  await edit("用户名", "Updated"); await edit("邮箱", "");
  await click("保存");
  expect(writes).toEqual([{ revision: 2, username: "updated", email: "" }]);
  await click("取消"); await click("关闭");
  expect(document.body.textContent).toContain("保存结果待核实");
  await click("核实保存结果");
  expect(setProfile).toHaveBeenLastCalledWith(saved);
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(writes).toHaveLength(1);
});
test("a rejected username stays editable and displays the service validation message", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/config")) return Response.json({ methods: { sms: true } });
    if (init.method === "POST") return Response.json({ error: { message: "用户名已被使用。" } }, { status: 409 });
    return Response.json(initial);
  }));
  await open(); await edit("用户名", "taken"); await click("保存");
  expect(document.querySelector("[role=alert]")?.textContent).toBe("用户名已被使用。");
  expect(field("用户名").value).toBe("taken");
  await edit("邮箱", "wrong-format");
  expect(field("邮箱").validity.typeMismatch).toBe(true);
});

test("first password is saved together with the initial root username using the current token", async () => {
  const profile = { ...initial, id: "root", username: null, password_enabled: false };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init: RequestInit) => {
    if (init.method === "GET") return Response.json(profile);
    writes.push(JSON.parse(String(init.body)));
    return Response.json({ ...profile, revision: 3, requires_login: true });
  }));
  await open(); await click("设置密码");
  await edit("用户名", "operator"); await edit("新密码", "sample-new-password");
  await edit("确认新密码", "sample-mismatch"); await edit("当前管理 Token", "example-proof");
  await click("保存");
  expect(writes).toHaveLength(0);
  expect(document.body.textContent).toContain("两次输入的新密码不一致");
  await click("取消"); await click("继续编辑");
  await edit("确认新密码", "sample-new-password"); await click("保存");
  expect(writes).toEqual([{ revision: 2, username: "operator", new_password: "sample-new-password", current_token: "example-proof" }]);
  expect(passwordSaved).toHaveBeenCalledOnce();
});
test("an uncertain password change cannot be resubmitted and offers a return to login", async () => {
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init: RequestInit) => {
    if (init.method === "GET") return Response.json(initial);
    writes.push(JSON.parse(String(init.body)));
    throw new TypeError("network");
  }));
  await open(); await click("修改密码");
  await edit("新密码", "example-new-password"); await edit("确认新密码", "example-new-password");
  await edit("当前密码", "example-old-password"); await click("保存");
  expect(writes).toEqual([{ revision: 2, new_password: "example-new-password", current_password: "example-old-password" }]);
  expect(document.querySelector("button[form=personal-profile]")).toBeNull();
  await click("取消"); expect(document.querySelector("[role=dialog]")).not.toBeNull();
  await click("返回登录核实"); expect(logout).toHaveBeenCalledOnce();
});
