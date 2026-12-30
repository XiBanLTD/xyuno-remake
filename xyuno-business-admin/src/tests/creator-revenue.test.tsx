// @vitest-environment jsdom
import "./ui-controls";
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CreatorRevenuePage } from "../live/domains/commerce/creator-revenue-page";
import { pointsText, retryForm, reverseForm, ruleForm, toMicros } from "../live/domains/commerce/creator-revenue-forms";
import { Evidence } from "../live/domains/workflows/evidence";
import { OrderAction } from "../live/domains/workflows/decision";
import { WorkOrderSourceBadge } from "../live/domains/workflows/badges";
import { defaultChecks } from "../live/domains/workflows/checklist";
import { supportsReplay } from "../live/shared/forms/replay";
import { modules } from "../app/navigation";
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
const rules: Row[] = [
  { version: 3, enabled: true, rate: "20.000000", cost: "0.030000", factor: "0.100000", exchange: 10, minimum: 1, settle_time: "15:30", effective_day: "2026-12-31", active: false },
  { version: 2, enabled: true, rate: "15.000000", cost: "0.023740", factor: "0.100000", exchange: 10, minimum: 1, settle_time: "14:00", effective_day: "2026-12-20", active: true },
];
const view = (over: Row = {}): Row => ({
  day: "2026-12-29", page: 1, total: 2, tenant_id: null, tenants: [{ id: "tenant-a", total: 5 }, { id: "tenant-b", total: 2 }],
  items: [{ author_id: "a1", author: "作者一", tenant_id: "tenant-a", publication_id: "pub1", title: "作品一", micros: "1500000000", reversed: "0" },
    { author_id: "a2", author: null, tenant_id: "tenant-b", publication_id: "pub2", title: "作品二", micros: "300500000", reversed: "100000000" }],
  net: "1700500000", estimated: "25", valuation: "40.36", issued: "25", settled_at: "2026-12-30T06:00:00Z", day_version: 2,
  rules, batches: [{ day: "2026-12-29", version: 2, settled_at: "2026-12-30T06:00:00Z", unassigned: 1, issued: "25" }],
  adjustments: [{ id: "x1", kind: "reverse", day: "2026-12-28", author_id: "a1", status: "pending", account_id: "operator-1", created_at: "2026-12-30T01:00:00Z", evidence: { reason: "核对", previous: "0", target: "100000000", title: "作品一" } },
    { id: "x2", kind: "retry", day: "2026-12-27", status: "rejected", account_id: "root", created_at: "2026-12-29T01:00:00Z", evidence: { reason: "补账" } }],
  can_configure: true, can_reconcile: true, ...over,
});
test("创作者分成：导航、重放登记、点数换算只用整数运算", () => {
  expect(modules.find(item => item.id === "creator-revenue")).toMatchObject({ title: "创作者分成", group: "财务管理" });
  expect(supportsReplay("POST", "product/creator-revenue")).toBe(true);
  expect(pointsText("1500000000")).toBe("1,500");
  expect(pointsText("300500000")).toBe("300.5");
  expect(pointsText("1")).toBe("0.000001");
  expect(pointsText("12345678901234567890")).toBe("12,345,678,901,234.56789");
  expect(pointsText(undefined)).toBe("—");
  expect(toMicros("300.5", "x")).toBe("300500000");
  expect(toMicros("0", "x")).toBe("0");
  expect(toMicros("9007199254740993", "x")).toBe("9007199254740993000000");
  for (const bad of ["", "-1", "1.1234567", "a", "1e3"]) expect(() => toMicros(bad, "冲正额"), bad).toThrow(/冲正额/);
});
test("规则表单：比例、系数、成本、兑换参数和时间都在提交前检查，版本取当前最新", () => {
  const spec = ruleForm(rules[0]);
  expect(spec.initial).toMatchObject({ enabled: "true", rate: "20.000000", settle_time: "15:30" });
  const base = { ...spec.initial, rate: "18.5" };
  expect(spec.body(base)).toEqual({ action: "rules", version: 3, enabled: true, rate: "18.5", cost: "0.030000", factor: "0.100000", exchange: 10, minimum: 1, settle_time: "15:30" });
  expect(spec.body({ ...base, enabled: "false" })).toMatchObject({ enabled: false });
  for (const [over, message] of [[{ rate: "101" }, /分成比例/], [{ rate: "1.1234567" }, /分成比例/], [{ factor: "-1" }, /电池包系数/], [{ cost: "10000" }, /单位电量成本/], [{ exchange: "0" }, /兑换参数/],
    [{ minimum: "10000" }, /最低提取/], [{ settle_time: "9:00" }, /HH:MM/], [{ rate: "50", factor: "5" }, /小于 100/]] as [Record<string, string>, RegExp][])
    expect(() => spec.body({ ...base, ...over }), JSON.stringify(over)).toThrow(message);
});
test("补结与冲正表单：冲正额换算为微电量，超额、无变化与缺原因被拒，租户取作者所在", () => {
  const page = view(), item = (page.items as Row[])[1];
  const reverse = reverseForm(page, item);
  expect(reverse.description).toContain("300.5 点");
  expect(reverse.initial).toMatchObject({ target: "100" });
  expect(reverse.body({ target: "150.5", reason: " 多算 " })).toEqual({ action: "reverse", tenant_id: "tenant-b", day: "2026-12-29", author: "a2", publication: "pub2", previous: "100000000", target: "150500000", reason: "多算" });
  expect(() => reverse.body({ target: "300.500001", reason: "x" })).toThrow(/不能超过核销额/);
  expect(() => reverse.body({ target: "100", reason: "x" })).toThrow(/没有变化/);
  expect(() => reverse.body({ target: "50", reason: " " })).toThrow(/原因/);
  expect(() => reverse.body({ target: "50", reason: "x".repeat(301) })).toThrow(/原因/);
  const retry = retryForm(page);
  expect(retry.initial).toMatchObject({ day: "2026-12-29", tenant_id: "tenant-a" });
  expect(retry.body({ ...retry.initial, reason: " 迟到流水 " })).toEqual({ action: "retry", tenant_id: "tenant-a", day: "2026-12-29", reason: "迟到流水" });
  expect(() => retry.body({ ...retry.initial, day: "12-29" })).toThrow(/YYYY-MM-DD/);
  expect(retryForm(view({ tenant_id: "tenant-b", tenants: [] })).initial.tenant_id).toBe("tenant-b");
});
test("创作者分成页：规则、当日明细、批次与申请；已结算才可申请冲正，提交先确认并带重放键", async () => {
  const fetched = vi.fn<typeof fetch>(async (_input, init) => init?.method === "POST" ? Response.json({ id: "x3", status: "pending", kind: "reverse", day: "2026-12-29" }) : Response.json(view()));
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<CreatorRevenuePage />));
  for (const expected of ["当前规则 v2：分成比例 15%，电池包系数 0.1，次日 14:00 结算", "新规则 v3 将于 2026-12-31 生效", "已于", "发放 25 个电池包", "估值 ¥40.36", "作者一", "作品二", "1,500", "300.5", "100",
    "最近结算批次", "补结与冲正申请", "待审批", "已驳回", "补结整日", "该日全部作者", "0 → 100", "operator-1", "不可领取、兑换或提现"]) expect(host.textContent, expected).toContain(expected);
  expect(host.textContent).not.toMatch(/读者\s*[:：]/);
  await act(async () => button("申请冲正", 0).click());
  expect(document.body.textContent).toContain("作品「作品一」（作者 a1）在 2026-12-29 的核销为 1,500 点");
  await edit(control("冲正后的累计额（点）"), "500");
  await edit(control("原因（300 字内）"), "重复计费");
  await act(async () => button("关闭").click());
  expect(document.body.textContent).toContain("有未保存的修改，关闭后将放弃这些修改。");
  await act(async () => button("继续编辑").click());
  const submit = [...document.querySelectorAll("button")].find(item => item.getAttribute("form") === "live-action")!;
  await act(async () => submit.click());
  expect(fetched.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  expect(document.body.textContent).toContain("请确认本次申请冲正操作");
  await act(async () => submit.click());
  const post = fetched.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(String(post[0])).toContain("/product/creator-revenue");
  expect(post[1]).toMatchObject({ headers: { "Idempotency-Key": expect.any(String) } });
  expect(JSON.parse(String(post[1]?.body))).toEqual({ action: "reverse", tenant_id: "tenant-a", day: "2026-12-29", author: "a1", publication: "pub1", previous: "0", target: "500000000", reason: "重复计费" });
});
test("创作者分成页：未结算的日子只看预估且不能冲正；无权限的身份看不到发布与补结", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(view({ settled_at: null, issued: null, can_configure: false, can_reconcile: false }))));
  await act(async () => root.render(<CreatorRevenuePage />));
  expect(host.textContent).toContain("尚未结算，按当前账本预估 25 个电池包");
  expect([...document.querySelectorAll("button")].some(item => item.textContent === "申请冲正")).toBe(false);
  for (const label of ["发布分成规则", "申请补结"]) expect([...document.querySelectorAll("button")].some(item => item.textContent === label), label).toBe(false);
});
test("创作者分成页：发布规则先确认，按当前版本提交", async () => {
  const fetched = vi.fn<typeof fetch>(async (_input, init) => init?.method === "POST" ? Response.json({ id: "4", effective_day: "2026-12-31" }) : Response.json(view()));
  vi.stubGlobal("fetch", fetched);
  await act(async () => root.render(<CreatorRevenuePage />));
  await act(async () => button("发布分成规则").click());
  await edit(control("创作者分成比例（%）"), "18");
  const submit = [...document.querySelectorAll("button")].find(item => item.getAttribute("form") === "live-action")!;
  await act(async () => submit.click());
  await act(async () => submit.click());
  const post = fetched.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(JSON.parse(String(post[1]?.body))).toMatchObject({ action: "rules", version: 3, rate: "18", enabled: true });
});
const order: Row = { id: "wo1", domain: "creator_settlement", source: "creator_settlement", state: "assigned", revision: 3, assignee: "root", case_id: "creator_adjustment_1", account_id: "operator-1", tenant_id: "tenant-a",
  config: { name: "创作者结算", actions: ["apply_settlement"], reasons: [], checks: [] },
  evidence: { kind: "reverse", day: "2026-12-28", author_id: "a1", publication_id: "pub1", evidence: { reason: "重复计费", previous: "0", target: "100500000", title: "作品一", author_name: "作者一", micros: "1500000000" } } };
test("创作者结算工单：只读展示申请与金额，不含读者，批准说明会执行，驳回必须写原因", async () => {
  await act(async () => root.render(<><Evidence order={order} /><WorkOrderSourceBadge value="creator_settlement" /></>));
  for (const expected of ["冲正申请", "2026-12-28", "作者一（a1）", "作品一（pub1）", "1,500 点", "0 点 → 100.5 点", "重复计费", "operator-1", "创作者结算"]) expect(host.textContent, expected).toContain(expected);
  expect(host.querySelector("button, input, textarea")).toBeNull();
  await act(async () => root.render(<Evidence order={{ ...order, evidence: { kind: "retry", day: "2026-12-27", evidence: { reason: "迟到流水" } } }} />));
  expect(host.textContent).toContain("补结申请");
  expect(host.textContent).not.toContain("冲正额");
  expect(defaultChecks("creator_settlement").map(check => check.id)).toEqual(["request", "effect"]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ state: "completed", revision: 4 })));
  await act(async () => root.render(<OrderAction order={order} operation="decide" close={vi.fn()} saved={vi.fn()} />));
  const select = document.querySelector('[data-slot="select-native"]') as HTMLSelectElement;
  expect([...select.options].map(o => o.value).filter(Boolean)).toEqual(["approved", "rejected"]);
  await edit(select, "approved");
  expect(document.body.textContent).toContain("批准后立即执行：整日重算并按冲正额调整该作品当日分成");
  expect(button("提交审核决定").disabled).toBe(false);
  await edit(select, "rejected");
  expect(document.body.textContent).toContain("驳回后不执行，任何作者的账目都不变");
  expect(button("提交审核决定").disabled).toBe(true);
  await edit(document.querySelector("textarea")!, "不需要");
  expect(button("提交审核决定").disabled).toBe(false);
});
