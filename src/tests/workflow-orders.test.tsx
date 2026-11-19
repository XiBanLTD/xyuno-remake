// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkflowPage } from "@/live/workflows/editor";
import { OrderAction } from "@/live/workflows/decision";
import { Evidence } from "@/live/workflows/evidence";
import type { Row } from "@/live/api";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, PointerEvent: MouseEvent });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
});
function button(label: string) {
  const node = [...document.querySelectorAll("button")].find(b => b.textContent === label);
  expect(node, label).toBeDefined(); return node!;
}
const click = (b: HTMLElement) => act(async () => b.click());
async function edit(node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value")!.set!.call(node, value);
    node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const choose = (value: string) => edit(document.querySelector("select")!, value);
const report: Row = { id: "r1", source: "report", domain: "report", revision: 4, can_suspend: false, config: { actions: ["hide_suspend","hide","reject_review","suspend"] },
  evidence: { target_type: "post", target_id: "post-1", target_account_id: "offender" } };
test("report filters the flow's choices by target and permission, then reconciles a lost response using the original decision", async () => {
  const calls: RequestInit[] = [];
  const saved = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/decide")) { calls.push(init); if (calls.length === 1) throw Error("lost response"); return Response.json({state:"unknown",revision:5}); }
    if (url.endsWith("/reconcile")) return Response.json({state:"completed",revision:6});
    return Response.json({state:"unknown",revision:5});
  }));
  await act(async () => root.render(<OrderAction order={report} operation="decide" close={vi.fn()} saved={saved} />));
  await choose("upheld");
  expect(document.body.textContent).not.toContain("停用账号");
  expect(document.body.textContent).not.toContain("驳回待审作品");
  await edit(document.querySelector("textarea")!, "举报证据成立");
  await click(button("提交审核决定")); expect(button("取消").disabled).toBe(true); expect(saved).not.toHaveBeenCalled();
  await click(button("核实同一请求")); expect(calls).toHaveLength(2);
  expect(calls[1].headers).toEqual(calls[0].headers); expect(calls[1].body).toBe(calls[0].body);
  expect(JSON.parse(String(calls[0].body))).toEqual({revision:4,conclusion:"upheld",reason:"举报证据成立",action:"hide"});
  expect(button("取消").disabled).toBe(true);
  await click(button("核实执行结果")); expect(saved).toHaveBeenCalledTimes(1);
});
test("generation input can be reviewed without output, but cannot be approved for delivery", async () => {
  const order: Row = { ...report, source:"generation",domain:"review",evidence:{input_text:"用户描述"},config:{actions:["release"]} };
  await act(async () => root.render(<><Evidence order={order} /><OrderAction order={order} operation="decide" close={vi.fn()} saved={vi.fn()} /></>));
  expect(host.textContent).toContain("用户描述"); expect(host.textContent).toContain("未提供");
  expect(document.querySelector<HTMLOptionElement>('option[value="approved"]')?.disabled).toBe(true);
  await choose("rejected"); expect(button("提交审核决定").disabled).toBe(true);
  await edit(document.querySelector("textarea")!, "材料不符合"); expect(button("提交审核决定").disabled).toBe(false);
});
test("editor guards actual draft changes, keeps inputs when continuing and reopens at the saved baseline", async () => {
  const flow = { id:"f", tenant_id:"t", source:"report",revision:1,version:0,draft:{name:"举报流程",reviewers:["a"],actions:["hide"],reasons:[]} };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.startsWith("/api/admin-users") ? {items:[]} : {items:[flow],can_manage:true,actor_id:"a",can_suspend:false})));
  await act(async () => root.render(<WorkflowPage />));
  await click(button("编辑草稿"));
  const name = document.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
  await edit(name,"临时名称"); await click(button("取消")); expect(document.body.textContent).toContain("有未保存的修改");
  await click(button("继续编辑")); expect(name.value).toBe("临时名称");
  await edit(name,"举报流程"); await click(button("取消")); expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click(button("编辑草稿")); await edit(document.querySelector('input[maxlength="80"]')!, "待放弃"); await click(button("取消")); await click(button("放弃修改"));
  await click(button("编辑草稿")); expect(document.querySelector<HTMLInputElement>('input[maxlength="80"]')!.value).toBe("举报流程");
});

test("required checks gate approval while rejection remains available", async () => {
  const order: Row = { id: "review-a", domain: "review", source: "generation", revision: 2,
    config: { checks: [{ id: "text", title: "核对文字", required: true }, { id: "extra", title: "备注", required: false }] },
    history: [], evidence: { generated_text: "本轮结果" } };
  const render = (row: Row) => act(async () => root.render(<OrderAction order={row} operation="decide" close={vi.fn()} saved={vi.fn()} />));
  await render(order);
  expect(document.querySelector<HTMLOptionElement>('option[value="approved"]')?.disabled).toBe(true);
  await choose("rejected"); await edit(document.querySelector("textarea")!, "材料不符"); expect(button("提交审核决定").disabled).toBe(false);
  await render({ ...order, history: [{ event: "check", check_id: "text", actor: "reviewer" }] });
  expect(document.querySelector<HTMLOptionElement>('option[value="approved"]')?.disabled).toBe(false);
});
