// @vitest-environment jsdom
import "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditSettingsPage } from "@/live/security-audit";

const auth = vi.hoisted(() => ({ profile: { role: "superadmin", permissions: [] as string[] } }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "retention-test", profile: auth.profile, target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@/live/infra/query", async () => {
  const { useState } = await import("react");
  return { useQuery: () => { const [query, setQuery] = useState<Record<string, string>>({}); return [query, (patch: Record<string, string | undefined>) => setQuery(previous => ({ ...previous, ...patch } as Record<string, string>))]; } };
});
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() } }));

const sync = { revision: 1, enabled: false, start_at: "2026-12-01 16:29:38.185605+08", interval_minutes: 10, credential_configured: true, region: "cn-shanghai", resource_type: "multiModal", state: { status: "idle", next_page: 1, last_success_at: null, watermark: null } };
const initialRetention = { audit_days: 180, moderation_request_days: 7, revision: 3, updated_by: "root-1", updated_at: "2026-12-20 03:04:05.123456+00" };
let retention: typeof initialRetention;
let rehearsal: boolean;
let patchMode: "ok" | "network" | "conflict" | "readonly" | "hold";
let release: (() => void) | undefined;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];
let host: HTMLDivElement, root: Root;
const patches = () => calls.filter(call => call.method === "PATCH");
const settingsReads = () => calls.filter(call => call.method === "GET" && call.url.endsWith("/settings")).length;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  auth.profile.role = "superadmin";
  retention = { ...initialRetention }; rehearsal = false; patchMode = "ok"; release = undefined; calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/settings/retention")) {
      if (patchMode === "network") throw new Error("offline");
      if (patchMode === "conflict") return Response.json({ error: { code: "revision_conflict", message: "保留期设置已变更，请刷新后重试。" } }, { status: 409 });
      if (patchMode === "readonly") return Response.json({ error: { code: "local_audit_read_only", message: "本地审计数据只读。" } }, { status: 409 });
      if (patchMode === "hold") await new Promise<void>(resolve => { release = resolve; });
      retention = { ...retention, audit_days: Number(body!.audit_days), moderation_request_days: Number(body!.moderation_request_days), revision: retention.revision + 1, updated_by: "root-1" };
      return Response.json({ ...sync, retention });
    }
    if (method === "GET" && url.endsWith("/settings")) return Response.json({ ...sync, retention, ...(rehearsal ? { data_source: { kind: "local_rehearsal" } } : {}) });
    return Response.json({ items: [] });
  }));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const render = async () => { await act(async () => { root.render(<AuditSettingsPage />); }); };
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const prompt = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (text: string) => [...document.querySelectorAll("button")].find(node => node.textContent === text);
const click = (text: string) => act(async () => {
  const target = button(text);
  if (!target) throw new Error("找不到按钮：" + text);
  target.click();
});
const input = (label: string) => document.getElementById([...document.querySelectorAll("label")].find(node => node.textContent === label)!.htmlFor) as HTMLInputElement;
const fill = (label: string, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(label), value);
  input(label).dispatchEvent(new Event("input", { bubbles: true }));
});
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const open = async () => { await render(); await click("编辑保留期"); };
const closers: [string, () => Promise<void>][] = [
  ["取消按钮", () => click("取消")],
  ["右上角关闭", () => act(async () => { document.querySelector<HTMLButtonElement>("[data-slot=dialog-close]")!.click(); })],
  ["Esc", () => act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); })],
  ["遮罩", () => act(async () => { document.querySelector("[data-slot=dialog-overlay]")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); })],
];
const discardText = "有未保存的修改，关闭后将放弃这些修改。";
const shrinkAudit = "审计记录将只保留最近 30 天。30 天前的审计记录将在下一次每小时清理时删除，删除后不可恢复。";

test("面板显示两项保留天数与最近修改，系统初始化显示为中文", async () => {
  await render();
  const panel = host.querySelector('[aria-label="数据保留"]')!;
  expect(panel.textContent).toContain("审计记录保留180天");
  expect(panel.textContent).toContain("检测去重记录保留7天");
  expect(panel.textContent).toContain("root-1");
  expect(panel.textContent).toContain("2026/12/20 11:04:05");
  retention = { ...retention, updated_by: "system:initial" };
  await act(async () => { root.unmount(); }); root = createRoot(host);
  await render();
  expect(host.querySelector('[aria-label="数据保留"]')!.textContent).toContain("系统初始化");
});

test("非超级管理员不显示修改入口，本地演练来源入口不可用并说明不运行清理", async () => {
  auth.profile.role = "admin";
  await render();
  expect(host.querySelector('[aria-label="数据保留"]')!.textContent).toContain("180");
  expect(button("编辑保留期")).toBeUndefined();
  auth.profile.role = "superadmin"; rehearsal = true;
  await act(async () => { root.unmount(); }); root = createRoot(host);
  await render();
  expect(button("编辑保留期")!.disabled).toBe(true);
  expect(host.querySelector('[aria-label="数据保留"]')!.textContent).toContain("本地演练来源不运行清理");
});

test("读取不到保留期时入口不可用且不显示数值", async () => {
  retention = undefined as never;
  await render();
  expect(button("编辑保留期")!.disabled).toBe(true);
  expect(host.querySelector('[aria-label="数据保留"]')!.textContent).not.toContain("天");
});

test("Dialog 为双列表单：左列标题与说明，右列输入，两项列宽一致", async () => {
  await open();
  const content = dialog()!;
  expect(content.classList.contains("admin-form")).toBe(true);
  const rowsOfForm = [...content.querySelectorAll<HTMLElement>(".admin-form-field")];
  expect(rowsOfForm).toHaveLength(2);
  for (const row of rowsOfForm) {
    expect(row.classList.contains("admin-form-field--stacked")).toBe(false);
    const [left, right] = [...row.children];
    expect(left.querySelector("label")).not.toBeNull();
    expect(left.querySelector("p")!.textContent).toMatch(/每小时清理时删除/);
    expect(right.classList.contains("admin-form-control")).toBe(true);
    expect(right.querySelector("input")).not.toBeNull();
  }
  expect(rowsOfForm.map(row => row.className)).toEqual([rowsOfForm[0].className, rowsOfForm[0].className]);
  expect(input("审计记录保留天数").value).toBe("180");
  expect(input("检测去重记录保留天数").value).toBe("7");
  expect(input("审计记录保留天数").type).toBe("number");
  expect([input("审计记录保留天数").min, input("审计记录保留天数").max, input("审计记录保留天数").step]).toEqual(["1", "3650", "1"]);
  expect(input("审计记录保留天数").getAttribute("aria-describedby")).toContain("audit-retention-audit_days-help");
  expect(content.textContent).toContain("被未结复核或未关闭告警引用的记录保留。");
  expect(button("保存")!.disabled).toBe(true);
});

test("只改大直接提交，不显示删除确认，并带 revision", async () => {
  await open();
  await fill("审计记录保留天数", "200"); await fill("检测去重记录保留天数", "7");
  await click("保存");
  expect(patches()).toHaveLength(1);
  expect(patches()[0].url.endsWith("/settings/retention")).toBe(true);
  expect(patches()[0].body).toEqual({ revision: 3, audit_days: 200, moderation_request_days: 7 });
  expect(dialog()).toBeNull(); expect(prompt()).toBeNull();
  expect(host.textContent).toContain("保留期设置已保存");
  expect(host.querySelector('[aria-label="数据保留"]')!.textContent).toContain("200");
});

test("改小时同一 Dialog 进入确认步骤，列出被改小的项，确认前不提交", async () => {
  await open();
  await fill("审计记录保留天数", "30");
  await click("保存");
  expect(patches()).toHaveLength(0);
  expect(dialog()!.textContent).toContain(shrinkAudit);
  expect(dialog()!.textContent).not.toContain("检测去重记录将只保留");
  expect(dialog()!.querySelector("input")).toBeNull();
  expect(button("返回修改")).toBeDefined(); expect(button("确认保存")).toBeDefined(); expect(button("保存")).toBeUndefined();
  await click("确认保存");
  expect(patches()).toHaveLength(1);
  expect(patches()[0].body).toEqual({ revision: 3, audit_days: 30, moderation_request_days: 7 });
  expect(dialog()).toBeNull(); expect(prompt()).toBeNull();
});

test("两项都改小时都列出；一项改大一项改小只列改小的项且一起提交", async () => {
  await open();
  await fill("审计记录保留天数", "30"); await fill("检测去重记录保留天数", "3");
  await click("保存");
  expect(dialog()!.textContent).toContain(shrinkAudit);
  expect(dialog()!.textContent).toContain("检测去重记录将只保留最近 3 天。3 天前的检测去重记录将在下一次每小时清理时删除，删除后不可恢复。");
  await click("返回修改");
  await fill("审计记录保留天数", "365");
  await click("保存");
  expect(dialog()!.textContent).not.toContain("审计记录将只保留");
  expect(dialog()!.textContent).toContain("检测去重记录将只保留最近 3 天。");
  await click("确认保存");
  expect(patches()[0].body).toEqual({ revision: 3, audit_days: 365, moderation_request_days: 3 });
});

test("返回修改保留已输入的值且不提交；再次保存回到确认步骤", async () => {
  await open();
  await fill("审计记录保留天数", "30"); await fill("检测去重记录保留天数", "9");
  await click("保存"); await click("返回修改");
  expect(patches()).toHaveLength(0);
  expect(input("审计记录保留天数").value).toBe("30");
  expect(input("检测去重记录保留天数").value).toBe("9");
  await click("保存");
  expect(dialog()!.textContent).toContain(shrinkAudit);
});

test.each(["0", "3651", "1.5", ""])("保留天数 %j 不是 1 至 3650 的整数时提示并不提交、不进入确认", async value => {
  await open();
  await fill("检测去重记录保留天数", value);
  await click("保存");
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("保留天数须为 1 至 3650 的整数。");
  expect(patches()).toHaveLength(0);
  expect(button("确认保存")).toBeUndefined();
  expect(input("检测去重记录保留天数")).not.toBeNull();
});

test.each(closers)("未修改时%s直接关闭", async (_name, close) => {
  await open();
  await close();
  expect(dialog()).toBeNull(); expect(prompt()).toBeNull();
});

test.each(closers)("有修改时%s提示放弃；继续编辑保留输入，放弃后重开按原值", async (_name, close) => {
  await open();
  await fill("审计记录保留天数", "200");
  await close();
  expect(prompt()!.textContent).toContain(discardText);
  expect(prompt()!.textContent).toContain("继续编辑"); expect(prompt()!.textContent).toContain("放弃修改");
  await click("继续编辑");
  expect(prompt()).toBeNull();
  expect(input("审计记录保留天数").value).toBe("200");
  await close(); await click("放弃修改");
  expect(dialog()).toBeNull();
  await click("编辑保留期");
  expect(input("审计记录保留天数").value).toBe("180");
  expect(patches()).toHaveLength(0);
});

test.each(closers)("改回初始值后%s不提示", async (_name, close) => {
  await open();
  await fill("审计记录保留天数", "200"); await fill("审计记录保留天数", "180");
  await close();
  expect(prompt()).toBeNull(); expect(dialog()).toBeNull();
});

test("确认步骤中关闭同样走关闭检查，继续编辑仍停留在确认步骤", async () => {
  await open();
  await fill("审计记录保留天数", "30"); await click("保存");
  await closers[0][1]();
  expect(prompt()!.textContent).toContain(discardText);
  await click("继续编辑");
  expect(dialog()!.textContent).toContain(shrinkAudit);
  await closers[2][1](); await click("放弃修改");
  expect(dialog()).toBeNull();
  expect(patches()).toHaveLength(0);
});

test.each(closers)("提交中%s无效，成功后直接关闭且不提示", async (_name, close) => {
  patchMode = "hold";
  await open();
  await fill("审计记录保留天数", "200");
  await click("保存"); await settle();
  expect(button("处理中…")!.disabled).toBe(true);
  expect(button("取消")!.disabled).toBe(true);
  expect(input("审计记录保留天数").disabled).toBe(true);
  await close();
  expect(dialog()).not.toBeNull(); expect(prompt()).toBeNull();
  await click("处理中…");
  expect(patches()).toHaveLength(1);
  await act(async () => { release!(); });
  await settle();
  expect(dialog()).toBeNull(); expect(prompt()).toBeNull();
});

test("提交中的重复触发被提交锁拦截", async () => {
  patchMode = "hold";
  await open();
  await fill("审计记录保留天数", "200");
  await click("保存");
  await act(async () => { input("审计记录保留天数").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(patches()).toHaveLength(1);
  await act(async () => { release!(); });
});

test("revision 冲突：显示刷新提示，保留输入，保存禁用，不自动重试，关闭仍提示放弃", async () => {
  patchMode = "conflict";
  await open();
  await fill("审计记录保留天数", "200");
  await click("保存");
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("保留期设置已变更。请关闭后刷新页面，核对最新设置再编辑。");
  expect(input("审计记录保留天数").value).toBe("200");
  expect(button("保存")!.disabled).toBe(true);
  await act(async () => { input("审计记录保留天数").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(patches()).toHaveLength(1);
  await closers[2][1]();
  expect(prompt()!.textContent).toContain(discardText);
});

test("冲突发生在确认步骤：确认保存禁用，可返回修改", async () => {
  patchMode = "conflict";
  await open();
  await fill("审计记录保留天数", "30"); await click("保存"); await click("确认保存");
  expect(button("确认保存")!.disabled).toBe(true);
  await click("返回修改");
  expect(input("审计记录保留天数").value).toBe("30");
  expect(button("保存")!.disabled).toBe(true);
});

test("本地演练模式的 409 显示后端原因而不是刷新提示", async () => {
  patchMode = "readonly";
  await open();
  await fill("审计记录保留天数", "200");
  await click("保存");
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("本地审计数据只读。");
  expect(button("保存")!.disabled).toBe(true);
});

test("结果未知：关闭受限，核实时只读取设置，一致则视为成功且不重复提交", async () => {
  patchMode = "network";
  await open();
  await fill("审计记录保留天数", "200");
  await click("保存");
  expect(dialog()!.textContent).toContain("保存结果待确认。请核实当前设置，勿重复提交。");
  expect(button("取消")!.disabled).toBe(true);
  expect(input("审计记录保留天数").disabled).toBe(true);
  for (const [, close] of closers) { await close(); expect(dialog()).not.toBeNull(); expect(prompt()).toBeNull(); }
  const before = settingsReads();
  retention = { ...retention, audit_days: 200, revision: 4 };
  await click("核实设置结果");
  expect(patches()).toHaveLength(1);
  expect(settingsReads()).toBe(before + 2);
  expect(dialog()).toBeNull(); expect(prompt()).toBeNull();
  expect(host.textContent).toContain("保留期设置已保存");
});

test("结果未知：读到的设置与提交内容不同时提示核对，不自动重试，仍受关闭限制", async () => {
  patchMode = "network";
  await open();
  await fill("审计记录保留天数", "30"); await click("保存"); await click("确认保存");
  expect(button("核实设置结果")).toBeDefined(); expect(button("返回修改")).toBeUndefined();
  await click("核实设置结果");
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain("当前设置与提交内容不同");
  expect(patches()).toHaveLength(1);
  expect(button("取消")!.disabled).toBe(true);
  await closers[2][1]();
  expect(dialog()).not.toBeNull(); expect(prompt()).toBeNull();
});

test("保存成功后重新打开按最新数据初始化，并使用最新 revision", async () => {
  await open();
  await fill("审计记录保留天数", "200"); await click("保存"); await settle();
  expect(dialog()).toBeNull();
  await click("编辑保留期");
  expect(input("审计记录保留天数").value).toBe("200");
  expect(button("保存")!.disabled).toBe(true);
  await fill("检测去重记录保留天数", "10"); await click("保存");
  expect(patches()[1].body).toEqual({ revision: 4, audit_days: 200, moderation_request_days: 10 });
});

test("后台刷新到新数据不改变已打开 Dialog 的初始值与提交的 revision", async () => {
  await open();
  await fill("审计记录保留天数", "200");
  retention = { ...retention, audit_days: 90, revision: 9 };
  await act(async () => { [...host.querySelectorAll("button")].find(node => node.textContent === "刷新")!.click(); });
  await settle();
  expect(host.querySelector('[aria-label="数据保留"]')!.textContent).toContain("90");
  expect(input("审计记录保留天数").value).toBe("200");
  await click("保存");
  expect(patches()[0].body).toEqual({ revision: 3, audit_days: 200, moderation_request_days: 7 });
});

test("键盘：Tab 顺序为两项输入再到按钮；Enter 提交当前步骤；确认步骤焦点在确认保存", async () => {
  await open();
  const focusable = [...dialog()!.querySelectorAll<HTMLElement>("input, button:not(:disabled)")];
  const names = focusable.map(node => node instanceof HTMLInputElement ? node.id : node.textContent);
  expect(names.slice(0, 2)).toEqual(["audit-retention-audit_days", "audit-retention-moderation_request_days"]);
  expect(names.indexOf("取消")).toBeGreaterThan(1);
  await fill("审计记录保留天数", "30");
  await act(async () => { input("审计记录保留天数").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  expect(dialog()!.textContent).toContain(shrinkAudit);
  expect(patches()).toHaveLength(0);
  expect(document.activeElement).toBe(button("确认保存"));
  await click("返回修改");
  expect(document.activeElement).toBe(input("审计记录保留天数"));
  await fill("审计记录保留天数", "200");
  await act(async () => { input("审计记录保留天数").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  expect(patches()).toHaveLength(1);
  expect(patches()[0].body).toEqual({ revision: 3, audit_days: 200, moderation_request_days: 7 });
});

test("键盘：未修改时 Enter 不提交", async () => {
  await open();
  await act(async () => { input("审计记录保留天数").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  expect(patches()).toHaveLength(0);
  expect(dialog()).not.toBeNull();
});
