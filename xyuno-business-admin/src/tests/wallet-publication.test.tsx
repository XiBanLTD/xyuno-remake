// @vitest-environment jsdom
import "./ui-controls";
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BenefitsPage } from "../live/domains/commerce/benefits-page";
import { benefitsForm, parseTiers, tierLines } from "../live/domains/commerce/benefits-form";
import { PurposePricesPage } from "../live/domains/billing/purpose-prices-page";
import { parseRules, purposePriceForm, ruleLines } from "../live/domains/billing/purpose-price-form";
import { ActionDialog } from "../live/shared/action-dialog";
import { formSpec, supportsReplay } from "../live/shared/operations/forms";
import { modules } from "../app/navigation";
import { canSeeV1Module } from "../app/support-access";
vi.mock("../live/auth/session", () => ({ useAdmin: () => ({ token: "operator", profile: { id: "root", role: "superadmin" }, target: { version: "v1" } }) }));
const P = 1_000_000;
const policy = { revision: 2, daily_plan: true, opening: 5, daily: 20, free_rounds: 20, updated_by: "root", created_at: "2026-12-30T00:00:00Z",
  tiers: [{ id: "vip", name: "月卡", opening: 100, daily: 50, unlimited: true }],
  rewards: { sources: { registration: { bucket: "general" }, checkin: { bucket: "timed_general" }, "vip:opening": { bucket: "general" }, "vip:daily": { bucket: "timed_general" } },
    limits: { timed: { limit: 9999, overflow: "partial" }, timed_general: { limit: 9999, overflow: "partial" } } } };
const prices = { revision: 3, updated_by: "root", effective_at: "2026-12-30T00:00:00Z", settings: { short_memory: { charge_below: 15, default_interval: 15 } },
  rules: [{ purpose: "turn", model: "m1", price: 2 * P, free_price: 1 * P, allow_free: true }, { purpose: "candidate", model: "m1", price: 1.5 * P, free_price: 0, allow_free: false }] };
let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("crypto", webcrypto); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const button = (label: string) => { const element = [...document.querySelectorAll("button")].find(item => item.textContent === label); expect(element, label).toBeDefined(); return element!; };
const control = (label: string) => [...document.querySelectorAll("label")].find(item => item.textContent?.startsWith(label))!.querySelector("input,textarea") as HTMLInputElement | HTMLTextAreaElement;
async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
test("权益与用途价格在导航中可达，写入走重放登记", () => {
  expect(modules.find(item => item.id === "benefits")).toMatchObject({ title: "权益", group: "商品与活动" });
  expect(modules.find(item => item.id === "purpose-prices")).toMatchObject({ title: "用途价格", group: "用量与计费" });
  for (const id of ["benefits", "purpose-prices"]) {
    expect(canSeeV1Module({ role: "superadmin" }, id)).toBe(true);
    expect(canSeeV1Module({ role: "admin" }, id)).toBe(false);
  }
  expect(supportsReplay("POST", "product/benefits")).toBe(true);
  expect(supportsReplay("POST", "product/purpose-prices")).toBe(true);
  expect(formSpec("benefits", "发布", policy).path).toBe("product/benefits");
  expect(formSpec("purpose-prices", "发布", prices).path).toBe("product/purpose-prices");
});
test("档位与用途价格按行解析，格式错误给出中文提示", () => {
  expect(parseTiers(tierLines(policy.tiers))).toEqual([{ id: "vip", name: "月卡", opening: 100, daily: 50, unlimited: true }]);
  expect(() => parseTiers("vip,月卡,100,50")).toThrow(/会员档位格式/);
  expect(() => parseTiers("vip,月卡,-1,50,是")).toThrow(/整数/);
  expect(ruleLines(prices.rules)).toBe("turn,m1,2,1,是\ncandidate,m1,1.5,0,否");
  expect(parseRules(ruleLines(prices.rules))).toEqual([{ purpose: "turn", model: "m1", price: 2 * P, free_price: P, allow_free: true }, { purpose: "candidate", model: "m1", price: 1.5 * P, free_price: 0, allow_free: false }]);
  expect(() => parseRules("nope,m1,1,0,否")).toThrow(/用途价格格式/);
  expect(() => parseRules("turn,m1,-1,0,否")).toThrow();
  const spec = purposePriceForm(prices);
  expect(() => spec.body({ ...spec.initial, charge_below: "4" })).toThrow(/5 至 20/);
  expect(spec.body(spec.initial)).toMatchObject({ expected_revision: 3, settings: { short_memory: { charge_below: 15, default_interval: 15 } } });
  const benefits = benefitsForm(policy);
  expect(() => benefits.body({ ...benefits.initial, free_rounds: "0" })).toThrow(/1 到 9,999/);
  const body = benefits.body({ ...benefits.initial, daily: "30" });
  expect(body).toMatchObject({ expected_revision: 2, daily: 30, daily_plan: true });
  expect((body.rewards as { sources: Record<string, unknown> }).sources["vip:daily"]).toEqual({ bucket: "timed_general" });
});
test("权益页显示当前版本与档位，发布带当前版本、重放键并在成功后刷新", async () => {
  const fetched = vi.fn<typeof fetch>(async (input, init) => init?.method === "POST" ? Response.json({ ...policy, revision: 3, free_rounds: 30 }) : Response.json(policy));
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<BenefitsPage />));
  expect(host.textContent).toContain("当前版本 2");
  expect(host.textContent).toContain("每日权益已启用");
  expect(host.textContent).toContain("月卡");
  expect(host.textContent).toContain("不限次");
  expect(host.textContent).toContain("限时通用");
  await act(async () => button("发布新版本").click());
  expect(button("保存修改").disabled).toBe(true);
  await type(control("普通用户每日 FREE 次数"), "30");
  expect(button("保存修改").disabled).toBe(false);
  await act(async () => button("保存修改").click());
  const post = fetched.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(post[0]).toBe("/api/v1/product/benefits");
  expect(post[1]).toMatchObject({ method: "POST", headers: { "Idempotency-Key": expect.any(String) } });
  expect(JSON.parse(String(post[1]?.body))).toMatchObject({ expected_revision: 2, free_rounds: 30, daily_plan: true });
  expect(fetched.mock.calls.filter(([, init]) => !init?.method || init.method === "GET").length).toBe(2);
});
test("用途价格页关闭有修改的发布窗口先询问，版本冲突要求刷新", async () => {
  const fetched = vi.fn<typeof fetch>(async (_input, init) => init?.method === "POST"
    ? Response.json({ code: "revision_conflict", error: "用途价格已经更新，请重新加载后核对。" }, { status: 409 }) : Response.json(prices));
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<PurposePricesPage />));
  expect(host.textContent).toContain("当前版本 3");
  expect(host.textContent).toContain("正常聊天");
  expect(host.textContent).toContain("先抵扣");
  await act(async () => button("发布新版本").click());
  await act(async () => button("关闭").click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await act(async () => button("发布新版本").click());
  await type(control("用途价格"), "turn,m1,3,1,是");
  await act(async () => button("关闭").click());
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
  await act(async () => button("继续编辑").click());
  expect(control("用途价格").value).toBe("turn,m1,3,1,是");
  await act(async () => button("保存修改").click());
  expect(document.body.textContent).toContain("记录状态发生冲突");
  expect(button("保存修改").disabled).toBe(true);
});
test("发布结果未知时保留原请求并只重试原键", async () => {
  const fetched = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("connection reset")).mockResolvedValueOnce(Response.json(prices));
  vi.stubGlobal("fetch", fetched);
  const saved = vi.fn();
  const spec = purposePriceForm(prices);
  await act(async () => root.render(<ActionDialog spec={{ ...spec, requireChange: false }} onClose={vi.fn()} onSaved={saved} />));
  await act(async () => button("提交").click());
  expect(button("重试原请求")).toBeDefined();
  await act(async () => button("重试原请求").click());
  expect(fetched.mock.calls[0][1]?.headers).toEqual(fetched.mock.calls[1][1]?.headers);
  expect(saved).toHaveBeenCalled();
});
