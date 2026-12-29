// @vitest-environment jsdom
import "./ui-controls";
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PaymentOffersPage } from "../live/domains/commerce/payment-offers-page";
import { fenOf, paymentOfferForm } from "../live/domains/commerce/payment-offer-form";
import { formSpec, supportsReplay } from "../live/shared/operations/forms";
import { modules } from "../app/navigation";
import { canSeeV1Module } from "../app/support-access";
vi.mock("../live/auth/session", () => ({ useAdmin: () => ({ token: "operator", profile: { id: "root", role: "superadmin" }, target: { version: "v1" } }) }));
let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("crypto", webcrypto); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const button = (label: string) => { const element = [...document.querySelectorAll("button")].find(item => item.textContent === label); expect(element, label).toBeDefined(); return element!; };
const control = (label: string) => [...document.querySelectorAll("label")].find(item => item.textContent?.startsWith(label))!.querySelector("input,textarea,select") as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
async function edit(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const offers = { items: [
  { tenant_id: "*", sku: "pack6", revision: 2, kind: "credits", name: "6电量", amount_minor: 600, base_points: 6, first_bonus_points: 2, regular_bonus_points: 1, days: null, channels: ["wechat"], enabled: true, updated_by: "root", created_at: "2026-12-30T00:00:00Z" },
  { tenant_id: "*", sku: "vip", revision: 1, kind: "membership", name: "月卡", amount_minor: 3000, base_points: 0, first_bonus_points: 0, regular_bonus_points: 0, days: 30, channels: ["wechat", "alipay"], enabled: false, updated_by: "root", created_at: "2026-12-30T00:00:00Z" },
] };
test("支付商品：导航、仅超级管理员、写入走重放登记", () => {
  expect(modules.find(item => item.id === "payment-offers")).toMatchObject({ title: "支付商品", group: "商品与活动" });
  expect(canSeeV1Module({ role: "superadmin" }, "payment-offers")).toBe(true);
  expect(canSeeV1Module({ role: "admin" }, "payment-offers")).toBe(false);
  expect(supportsReplay("POST", "product/payment-offers")).toBe(true);
  expect(formSpec("payment-offers", "发布", offers.items[0]).path).toBe("product/payment-offers");
});
test("支付商品表单：元转分、本金与赠电、月卡天数，带当前版本；新增从 0 开始", () => {
  expect(fenOf("6")).toBe(600);
  expect(fenOf("6.5")).toBe(650);
  expect(fenOf("0.01")).toBe(1);
  for (const bad of ["0", "-1", "1.234", "", "abc", "99999999"]) expect(() => fenOf(bad), bad).toThrow();
  const pack = paymentOfferForm(offers.items[0]);
  expect(pack.body({ ...pack.initial, price: "7" })).toEqual({ items: [{ sku: "pack6", expected_revision: 2, kind: "credits", name: "6电量", amount_minor: 700, base_points: 6,
    first_bonus_points: 2, regular_bonus_points: 1, days: null, channels: ["wechat"], enabled: true }] });
  expect(() => pack.body({ ...pack.initial, base_points: "0" })).toThrow(/本金电量/);
  expect(() => pack.body({ ...pack.initial, first_bonus_points: "-1" })).toThrow(/首充赠电/);
  const card = paymentOfferForm(offers.items[1]);
  expect(card.body({ ...card.initial, alipay: "false" })).toMatchObject({ items: [{ sku: "vip", expected_revision: 1, kind: "membership", days: 30, base_points: 0, channels: ["wechat"], enabled: false }] });
  expect(() => card.body({ ...card.initial, days: "0" })).toThrow(/有效天数/);
  const fresh = paymentOfferForm();
  expect(fresh.title).toBe("新增支付商品");
  expect(fresh.body({ ...fresh.initial, sku: "p2", name: "新包", price: "1", base_points: "1" })).toMatchObject({ items: [{ sku: "p2", expected_revision: 0, kind: "credits", channels: [] }] });
  expect(() => fresh.body({ ...fresh.initial })).toThrow(/商品编号/);
});
test("支付商品页：显示当前版本与渠道，发布带当前版本与重放键，版本冲突要求刷新", async () => {
  const fetched = vi.fn<typeof fetch>(async (_input, init) => init?.method === "POST"
    ? Response.json({ code: "revision_conflict", error: "商品 pack6 已在其他操作中修改，请刷新后重试。" }, { status: 409 }) : Response.json(offers));
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<PaymentOffersPage />));
  const text = host.textContent ?? "";
  for (const expected of ["6电量", "pack6", "6.00", "首充 2", "微信支付", "微信支付、支付宝", "上架", "下架", "月卡"]) expect(text, expected).toContain(expected);
  await act(async () => button("新增商品").click());
  expect(document.body.textContent).toContain("新增支付商品");
  await act(async () => button("关闭").click());
  await act(async () => [...document.querySelectorAll("button")].filter(b => b.textContent === "发布新版本")[0].click());
  expect(button("保存修改").disabled).toBe(true);
  await edit(control("售价（元）") as HTMLInputElement, "7");
  await act(async () => button("保存修改").click());
  const post = fetched.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(post[0]).toBe("/api/v1/product/payment-offers");
  expect(post[1]).toMatchObject({ headers: { "Idempotency-Key": expect.any(String) } });
  expect(JSON.parse(String(post[1]?.body)).items[0]).toMatchObject({ sku: "pack6", expected_revision: 2, amount_minor: 700 });
  expect(document.body.textContent).toContain("记录状态发生冲突");
  expect(button("保存修改").disabled).toBe(true);
});
