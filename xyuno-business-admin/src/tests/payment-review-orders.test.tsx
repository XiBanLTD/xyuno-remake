// @vitest-environment jsdom
import "./ui-controls";
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Evidence } from "../live/domains/workflows/evidence";
import { OrderAction } from "../live/domains/workflows/decision";
import { WorkOrderConclusionBadge, WorkOrderSourceBadge } from "../live/domains/workflows/badges";
import type { Row } from "../live/infra/api";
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
const order: Row = { id: "wo1", domain: "payment_review", source: "payment_review", revision: 3, assignee: "root", case_id: "prv_1", account_id: "a1", tenant_id: "t",
  config: { name: "支付核对", actions: ["record_conclusion"], reasons: ["已在商户后台核实"], checks: [] },
  evidence: { kind: "refund_signal", order_id: "order_x", peer_order_id: "order_y", evidence: { reason: "refund", channel: "wechat", out_trade_no: "n1", transaction_id: "4200001", expected_total: 600, observed_total: 600, payer_total: 600, order_status: "paid", delivered: true, observed_at: "2026-12-30T00:00:00Z" } } };
test("支付核对工单：证据只读，写明不退款不扣回，未知类型与原因保留原码", async () => {
  await act(async () => root.render(<Evidence order={order} />));
  const text = host.textContent ?? "";
  for (const expected of ["待核事实", "退款信号", "收到退款信号", "微信支付", "order_x", "order_y", "4200001", "6.00 元", "已发货，原账保留", "不会退款、扣回或修改订单"]) expect(text, expected).toContain(expected);
  expect(host.querySelector("button, input, textarea")).toBeNull();
  await act(async () => root.render(<Evidence order={{ ...order, evidence: { kind: "mystery", evidence: { reason: "new_reason" } } }} />));
  expect(host.textContent).toContain("未知类型");
  expect(host.textContent).toContain("new_reason");
});
test("支付核对工单：四种结论，说明必填，提交只含结论与说明，结果未知时核实原请求", async () => {
  const calls: RequestInit[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/decide")) { calls.push(init); if (calls.length === 1) throw Error("lost response"); return Response.json({ state: "unknown", revision: 4 }); }
    return Response.json({ state: "completed", revision: 5 });
  }));
  const saved = vi.fn(), close = vi.fn();
  await act(async () => root.render(<OrderAction order={order} operation="decide" close={close} saved={saved} />));
  const select = document.querySelector('[data-slot="select-native"]') as HTMLSelectElement;
  expect([...select.options].map(o => o.value).filter(Boolean)).toEqual(["verified_paid", "verified_unpaid", "refund_handled", "no_action"]);
  expect(document.body.textContent).toContain("审核结论");
  expect(button("提交审核决定").disabled).toBe(true);
  await edit(select, "refund_handled");
  expect(document.body.textContent).toContain("不退款、不扣回，也不改变订单与账务");
  expect(document.body.textContent).toContain("结论说明（必填）");
  expect(button("提交审核决定").disabled).toBe(true);
  await edit(document.querySelector("textarea")!, "已在商户后台核实并退款");
  await act(async () => button("提交审核决定").click());
  expect(button("取消").disabled).toBe(true);
  expect(JSON.parse(String(calls[0].body))).toEqual({ revision: 3, conclusion: "refund_handled", reason: "已在商户后台核实并退款" });
  await act(async () => button("核实同一请求").click());
  expect(calls[1].headers).toEqual(calls[0].headers);
  expect(calls[1].body).toBe(calls[0].body);
  await act(async () => button("核实执行结果").click());
  expect(saved).toHaveBeenCalledTimes(1);
});
test("支付核对工单：有输入时关闭先询问，继续编辑保留输入，放弃才关闭", async () => {
  const close = vi.fn();
  await act(async () => root.render(<OrderAction order={order} operation="decide" close={close} saved={vi.fn()} />));
  await act(async () => button("取消").click());
  expect(close).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<OrderAction order={{ ...order, id: "wo2" }} operation="decide" close={close} saved={vi.fn()} />));
  await edit(document.querySelector("textarea")!, "草稿");
  await act(async () => button("取消").click());
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
  await act(async () => button("继续编辑").click());
  expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe("草稿");
  expect(close).toHaveBeenCalledTimes(1);
  await act(async () => button("取消").click());
  await act(async () => button("放弃修改").click());
  expect(close).toHaveBeenCalledTimes(2);
});
test("来源与结论标签用中文，未知值保留原码", async () => {
  await act(async () => root.render(<><WorkOrderSourceBadge value="payment_review" /><WorkOrderConclusionBadge value="verified_paid" /><WorkOrderConclusionBadge value="strange" /></>));
  expect(host.textContent).toContain("支付核对");
  expect(host.textContent).toContain("核实已付款");
  expect(host.textContent).toContain("未知结论");
});
