// @vitest-environment jsdom
import "./ui-controls";
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NoticesPage } from "../live/domains/content/notices-page";
import { noticeForm, parseAccounts } from "../live/domains/content/notice-forms";
import { Evidence } from "../live/domains/workflows/evidence";
import { OrderAction } from "../live/domains/workflows/decision";
import { WorkOrderSourceBadge } from "../live/domains/workflows/badges";
import { defaultChecks } from "../live/domains/workflows/checklist";
import { supportsReplay } from "../live/shared/forms/replay";
import { modules } from "../app/navigation";
import { canSeeV1Module } from "../app/support-access";
import type { Row } from "../live/infra/api";
vi.mock("../live/auth/session", () => ({ useAdmin: () => ({ token: "operator", profile: { id: "root", role: "superadmin" }, target: { version: "v1" } }) }));
let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("crypto", webcrypto); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const button = (label: string, index = 0) => { const found = [...document.querySelectorAll("button")].filter(item => item.textContent === label); expect(found[index], label).toBeDefined(); return found[index]; };
const control = (label: string) => (document.querySelector(`input[aria-label="${label}"]`) ?? [...document.querySelectorAll("label")].find(item => item.textContent?.startsWith(label))?.querySelector("input,textarea,select")) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
async function edit(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const page = { tenant_id: "tenant-a", tenants: [{ id: "tenant-a", total: 3 }, { id: "tenant-b", total: 1 }], total: 3, tiers: [{ id: "vip", name: "尊享" }], timed_limit: 100,
  history: [{ id: "n1", created_at: "2026-12-30T00:00:00Z", title: "上线公告", reward: "none", status: "sent", label: "", total: 3, claimed: 0 },
    { id: "n2", created_at: "2026-12-30T01:00:00Z", title: "补偿", reward: "general", status: "pending", label: "永久通用电量 × 5", total: 3, claimed: 0 }] };
test("系统通知：导航、权限可见、写入走重放登记", () => {
  expect(modules.find(item => item.id === "notices")).toMatchObject({ title: "系统通知", group: "内容管理" });
  expect(canSeeV1Module({ role: "superadmin" }, "notices")).toBe(true);
  expect(canSeeV1Module({ role: "admin" }, "notices")).toBe(false);
  expect(canSeeV1Module({ role: "admin", permissions: ["product.notice.send"] }, "notices")).toBe(true);
  expect(supportsReplay("POST", "product/notices")).toBe(true);
});
test("通知表单：受众、奖励、上限与截止时间在提交前检查，确认人数随受众", () => {
  expect(parseAccounts("a1, a2\na2  a3，a4")).toEqual(["a1", "a2", "a3", "a4"]);
  expect(() => parseAccounts("  ")).toThrow(/至少一个/);
  expect(() => parseAccounts(Array.from({ length: 501 }, (_, i) => "a" + i).join("\n"))).toThrow(/500/);
  const spec = noticeForm({ tenant_id: "tenant-a", total: 3, tiers: [{ id: "vip", name: "尊享" }], timed_limit: 100 });
  const base = { ...spec.initial, title: " 公告 ", text: "正文" };
  expect(spec.body(base)).toEqual({ tenant_id: "tenant-a", title: "公告", text: "正文", all: true, ids: [], expected: 3, reward: "none" });
  expect(spec.body({ ...base, audience: "ids", ids: "a1\na2" })).toMatchObject({ all: false, ids: ["a1", "a2"], expected: 2 });
  expect(spec.body({ ...base, reward: "general", points: "5" })).toMatchObject({ reward: "general", points: 5 });
  expect(() => spec.body({ ...base, reward: "general", points: "0" })).toThrow(/电量/);
  expect(() => spec.body({ ...base, reward: "timed_general", points: "101" })).toThrow(/持有上限 100/);
  expect(spec.body({ ...base, reward: "membership", sku: "vip", days: "30" })).toMatchObject({ reward: "membership", sku: "vip", days: 30 });
  expect(() => spec.body({ ...base, reward: "membership", days: "0" })).toThrow(/会员天数/);
  expect(() => spec.body({ ...base, reward: "general", points: "5", deadline: "2020-01-01T00:00" })).toThrow(/截止时间/);
  expect(spec.body({ ...base, reward: "general", points: "5", deadline: "2999-01-01T00:00" }).deadline).toBe(new Date("2999-01-01T00:00").toISOString());
  expect(spec.body({ ...base, deadline: "2999-01-01T00:00" })).not.toHaveProperty("deadline");
  expect(() => spec.body({ ...base, title: "" })).toThrow(/标题/);
  expect(() => noticeForm({ tenant_id: "t", total: 0, tiers: [], timed_limit: 1 }).body(base)).toThrow(/没有可发送/);
  expect(() => noticeForm({ tenant_id: "t", total: 1, tiers: [], timed_limit: 1 }).body({ ...base, reward: "membership", sku: "" })).toThrow(/会员档位/);
});
test("系统通知页：租户与历史、查找账号、发送先确认再提交，带奖励提示进入审批", async () => {
  const fetched = vi.fn<typeof fetch>(async (input, init) => {
    if (init?.method === "POST") return Response.json({ id: "n3", status: "pending", total: 3 });
    if (String(input).includes("q=a2")) return Response.json({ tenant_id: "tenant-a", items: [{ id: "a2", name: "玩家二" }] });
    return Response.json(page);
  });
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<NoticesPage />));
  for (const expected of ["上线公告", "补偿", "已发送", "待审批", "永久通用电量 × 5", "租户 tenant-a 当前有 3 个正常账号"]) expect(host.textContent, expected).toContain(expected);
  await edit(control("查找账号") as HTMLInputElement, "a2");
  await act(async () => button("查找").click());
  expect(host.textContent).toContain("玩家二");
  await act(async () => button("发送通知").click());
  await edit(control("标题（80 字内）"), "奖励通知");
  await edit(control("正文（1500 字内）"), "请领取");
  expect(control("电量（点）")).toBeUndefined();
  await edit(control("奖励"), "general");
  await edit(control("电量（点）"), "5");
  await act(async () => button("关闭").click());
  expect(document.body.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
  await act(async () => button("继续编辑").click());
  const submit = [...document.querySelectorAll("button")].find(item => item.getAttribute("form") === "live-action")!;
  await act(async () => submit.click());
  expect(fetched.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  expect(document.body.textContent).toContain("请确认本次发送系统通知操作");
  await act(async () => submit.click());
  const post = fetched.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(String(post[0])).toContain("/product/notices");
  expect(post[1]).toMatchObject({ headers: { "Idempotency-Key": expect.any(String) } });
  expect(JSON.parse(String(post[1]?.body))).toEqual({ tenant_id: "tenant-a", title: "奖励通知", text: "请领取", all: true, ids: [], expected: 3, reward: "general", points: 5 });
});
const order: Row = { id: "wo1", domain: "notice_grant", source: "notice_grant", state: "assigned", revision: 3, assignee: "root", case_id: "notice_1", account_id: "operator-1", tenant_id: "tenant-a",
  config: { name: "通知发奖", actions: ["send_notice"], reasons: [], checks: [] },
  evidence: { title: "补偿", text: "请在截止前领取", reward: "membership", evidence: { audience: "all", ids: [], expected: 3, plan: { id: "vip", name: "尊享", days: 30 }, deadline: "2026-12-31T00:00:00Z" } } };
test("通知发奖工单：只读展示通知与奖励，批准说明会发送，驳回必须写原因，不显示用户链接", async () => {
  await act(async () => root.render(<><Evidence order={order} /><WorkOrderSourceBadge value="notice_grant" /></>));
  for (const expected of ["待发送的通知", "补偿", "请在截止前领取", "会员 · 尊享 30 天", "该租户全部正常账号", "确认人数 3", "operator-1", "通知发奖"]) expect(host.textContent, expected).toContain(expected);
  expect(host.querySelector("button, input, textarea")).toBeNull();
  expect(defaultChecks("notice_grant").map(check => check.id)).toEqual(["content", "reward"]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ state: "completed", revision: 4 })));
  await act(async () => root.render(<OrderAction order={order} operation="decide" close={vi.fn()} saved={vi.fn()} />));
  const select = document.querySelector('[data-slot="select-native"]') as HTMLSelectElement;
  expect([...select.options].map(o => o.value).filter(Boolean)).toEqual(["approved", "rejected"]);
  await edit(select, "approved");
  expect(document.body.textContent).toContain("批准后向租户 tenant-a 的 3 个正常账号发送通知");
  expect(button("提交审核决定").disabled).toBe(false);
  await edit(select, "rejected");
  expect(document.body.textContent).toContain("驳回后不发送通知");
  expect(button("提交审核决定").disabled).toBe(true);
  await edit(document.querySelector("textarea")!, "金额过大");
  expect(button("提交审核决定").disabled).toBe(false);
});
