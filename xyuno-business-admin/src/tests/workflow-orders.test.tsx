import './ui-controls'
// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkflowPage } from "@/live/domains/workflows/editor";
import { OrderAction } from "@/live/domains/workflows/decision";
import { OrderChecklist, useCheckConfirmation } from "@/live/domains/workflows/checklist";
import { Evidence } from "@/live/domains/workflows/evidence";
import type { Row } from "@/live/infra/api";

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
const choose = (value: string) => edit(document.querySelector('[data-slot="select-native"]')!, value);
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
test("publication opens on the submitted snapshot and keeps unavailable attachments visible", async () => {
  const order: Row = { case_id: "review-1", source: "publication", domain: "review", evidence: {
    snapshot: { name: "长明引", content: { introduction: "送审时的作品简介" } },
    assets: [{ id: "cover-a" }],
  }};
  await act(async () => root.render(<Evidence order={order} />));
  expect(host.querySelector("h2")?.textContent).toBe("送审作品快照");
  expect(host.textContent).toContain("送审时的作品简介");
  expect(host.textContent).not.toMatch(/用户输入|生成结果/);
  expect(host.textContent).toContain("cover-a · 图片暂不可用");

  await act(async () => root.render(<Evidence order={{ ...order, evidence: {} }} />));
  expect(host.textContent).toContain("此工单缺少送审作品快照。");
  expect(host.querySelector("iframe")).toBeNull();
});

test("report shows the reported material without generation placeholders", async () => {
  await act(async () => root.render(<Evidence order={{ ...report, evidence: {
    ...report.evidence as Row, reason: "举报说明", target_evidence: { text: "举报时的原文" },
  } }} />));
  expect(host.textContent).toContain("举报时的原文");
  expect(host.textContent).not.toMatch(/用户输入|生成结果|送审作品快照/);
});
test("generation input can be reviewed without output, but cannot be approved for delivery", async () => {
  const order: Row = { ...report, source:"generation",domain:"review",evidence:{input_text:"用户描述"},config:{actions:["release"]} };
  await act(async () => root.render(<><Evidence order={order} /><OrderAction order={order} operation="decide" close={vi.fn()} saved={vi.fn()} /></>));
  expect(host.textContent).toContain("用户描述"); expect(host.textContent).toContain("本轮未提供可发放的生成结果。");
  expect(document.querySelector<HTMLOptionElement>('option[value="approved"]')?.disabled).toBe(true);
  await choose("rejected"); expect(button("提交审核决定").disabled).toBe(true);
  await edit(document.querySelector("textarea")!, "材料不符合"); expect(button("提交审核决定").disabled).toBe(false);
});
test("generation audio uses signed detail assets, is keyboard focusable and can be approved", async () => {
  const expiry = Math.floor(Date.now() / 1000) + 60;
  const order: Row = { ...report, source: "generation", domain: "review", config: {actions: ["release"]},
    evidence: {generated_audio: ["recording"]},
    review_assets: {recording: {id: "recording", mime: "audio/wav", url: "https://assets.invalid/review.wav", expires_at: expiry}} };
  await act(async () => root.render(<Evidence order={order} />));
  const player = host.querySelector<HTMLAudioElement>("audio")!;
  expect(player.getAttribute("aria-label")).toBe("生成音频 1");
  expect(player.controls).toBe(true);
  expect(player.preload).toBe("none");
  expect(player.src).toBe("https://assets.invalid/review.wav");
  player.focus();
  expect(document.activeElement).toBe(player);
  await act(async () => player.dispatchEvent(new Event("error")));
  expect(host.textContent).toContain("音频加载失败");
  expect(host.querySelector("audio")).toBeNull();
  await act(async () => root.render(<OrderAction order={order} operation="decide" close={vi.fn()} saved={vi.fn()} />));
  expect(document.querySelector<HTMLOptionElement>('option[value="approved"]')?.disabled).toBe(false);
  await choose("approved");
  expect(button("提交审核决定").disabled).toBe(false);
});

test("generated audio cannot be approved when signed evidence is missing or expired", async () => {
  const order: Row = { ...report, source: "generation", domain: "review", config: {actions: ["release"]},
    evidence: {generated_audio: ["missing", "expired"]},
    review_assets: {
      expired: {id: "expired", mime: "audio/wav", url: "https://assets.invalid/expired.wav", expires_at: 1},
      unrelated: {id: "unrelated", mime: "audio/wav", url: "https://assets.invalid/unrelated.wav", expires_at: 4000000000},
    },
  };
  await act(async () => root.render(<><Evidence order={order} /><OrderAction order={order} operation="decide" close={vi.fn()} saved={vi.fn()} /></>));
  expect(host.querySelector("audio")).toBeNull();
  expect(host.textContent).toContain("生成音频 1 · 音频暂不可用");
  expect(host.textContent).toContain("生成音频 2 · 音频链接已过期");
  expect(document.querySelector<HTMLOptionElement>('option[value="approved"]')?.disabled).toBe(true);
  await choose("rejected");
  await edit(document.querySelector("textarea")!, "无法核对生成音频");
  expect(button("提交审核决定").disabled).toBe(false);
});

test("editor guards actual draft changes, keeps inputs when continuing and reopens at the saved baseline", async () => {
  const flow = { id:"f", tenant_id:"t", source:"report",revision:1,version:0,draft:{name:"举报流程",reviewers:["a"],actions:["hide"],reasons:[]} };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.startsWith("/api/v1/admin-users") ? {items:[]} : {items:[flow],can_manage:true,actor_id:"a",can_suspend:false})));
  await act(async () => root.render(<WorkflowPage />));
  await click(button("编辑草稿"));
  const name = document.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
  await edit(name,"临时名称"); await click(button("取消")); expect(document.body.textContent).toContain("有未保存的修改");
  await click(button("继续编辑")); expect(name.value).toBe("临时名称");
  await edit(name,"举报流程"); await click(button("取消")); expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click(button("编辑草稿")); await edit(document.querySelector('input[maxlength="80"]')!, "待放弃"); await click(button("取消")); await click(button("放弃修改"));
  await click(button("编辑草稿")); expect(document.querySelector<HTMLInputElement>('input[maxlength="80"]')!.value).toBe("举报流程");
});

test("reviewer search narrows as you type, appends pages and keeps checked people across queries", async () => {
  const person = (id: string) => ({ id, name: "审核员", username: id + "_login", tenant_id: "team", role: "admin", disabled: false });
  const requests: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.startsWith("/api/v1/admin-users")) return Response.json({ items: [], can_manage: true, create_tenant_id: "team" });
    const params = new URL(url, "http://localhost").searchParams;
    requests.push(params);
    if (params.get("q") === "dealer" && !params.get("cursor"))
      return Response.json({ items: [person("dealer_a"), { ...person("other"), tenant_id: "elsewhere" }, { ...person("off"), disabled: true }], next_cursor: "dealer_a" });
    return Response.json({ items: [person("dealer_b")] });
  }));
  vi.useFakeTimers();
  try {
    await act(async () => root.render(<WorkflowPage />));
    await click(button("新建流程"));
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜索可选审核人员"]')!;
    const matches = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    const key = (value: string) => act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true })); });
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await edit(input, "d"); await edit(input, "dealer"); await settle();
    expect(requests.map(p => p.get("q"))).toEqual(["dealer"]);
    expect(requests[0].get("reviewer_tenant")).toBe("team");
    expect(document.body.textContent).not.toContain("适用租户");
    expect(matches()).toHaveLength(1);
    await key("ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(matches()[0].id);
    await key("Enter"); await click(button("更多人员")); await settle();
    expect(matches().map(m => m.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    await edit(input, "dealer_b"); await settle();
    expect(matches()).toHaveLength(1);
    expect(matches()[0].textContent).toContain("dealer_b_login");
    expect(document.querySelector('[aria-label="移除 审核员（dealer_a_login）"]')).not.toBeNull();
    await click(button("审核员（dealer_a_login） ×")); await click(button("取消"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally { vi.useRealTimers(); }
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

test("confirmation waits for the server and the visible checkmark before advancing the checklist", async () => {
  const initial: Row = { id: "work-a", state: "assigned", revision: 1, config: { checks: [
    { id: "one", title: "核对文字", required: true }, { id: "two", title: "核对图片", required: true },
  ] }, history: [] };
  function Checklist() {
    const [order, setOrder] = useState(initial);
    const command = useCheckConfirmation(setOrder);
    return <OrderChecklist order={order} command={command} canConfirm />;
  }
  let respond!: (response: Response) => void;
  const request = vi.fn(() => new Promise<Response>(resolve => { respond = resolve; }));
  vi.stubGlobal("fetch", request);
  vi.useFakeTimers();
  try {
    await act(async () => root.render(<Checklist />));
    await click(button("确认并下一步"));
    expect(request).toHaveBeenCalledTimes(1);
    expect(button("确认中…").disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(host.querySelector('[aria-label="已确认检查项"]')?.textContent).toBe("0 / 2");
    await act(async () => respond(Response.json({ ...initial, revision: 2, history: [
      { event: "check", check_id: "one", actor: "reviewer" },
    ] })));
    expect(button("核对文字已确认").getAttribute("aria-expanded")).toBe("true");
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(button("核对图片当前项").getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[aria-label="已确认检查项"]')?.textContent).toBe("1 / 2");
  } finally {
    vi.useRealTimers();
  }
});

test("decision aggregates only current issues, blocks an optional finding and preserves edits on refresh", async () => {
  const checks = [{ id: "proof", title: "核对证据", required: false }, { id: "target", title: "核对对象", required: true }];
  const events = [
    { event: "check_issue", check_id: "target", reason: "对象待核实" },
    { event: "check_resolved", check_id: "target" },
    { event: "check_issue", check_id: "proof", reason: "缺少原图" },
  ];
  const order = { ...report, config: { checks }, history: events };
  const saved = vi.fn(), close = vi.fn();
  const render = (revision: number) => act(async () => root.render(
    <OrderAction order={{ ...order, revision }} initialConclusion="dismissed" operation="decide" close={close} saved={saved} />));
  const request = vi.fn(async () => Response.json({ state: "completed" }));
  vi.stubGlobal("fetch", request);
  await render(5);
  expect(document.querySelector<HTMLOptionElement>('option[value="upheld"]')?.disabled).toBe(true);
  expect(document.querySelector("textarea")!.value).toBe("核对证据：缺少原图");
  expect(document.body.textContent).not.toContain("对象待核实");
  await edit(document.querySelector("textarea")!, "请补充原始图片");
  await render(6);
  expect(document.querySelector("textarea")!.value).toBe("请补充原始图片");
  await click(button("提交审核决定"));
  expect(request).toHaveBeenCalledWith(expect.stringContaining("/decide"), expect.objectContaining({
    body: JSON.stringify({ revision: 6, conclusion: "dismissed", reason: "请补充原始图片" }),
  }));
  expect(saved).toHaveBeenCalledOnce();
});

test("creator review shows the application and previews the grant before submitting", async () => {
  const saved = vi.fn();
  const fetcher = vi.fn(async () => Response.json({state:"completed"}));
  vi.stubGlobal("fetch", fetcher);
  const order: Row = { id:"creator-order", domain:"creator", source:"creator", revision:3,
    account_id:"candidate", evidence:{statement:"原创作品申请"}, config:{actions:["approve"]} };
  await act(async () => root.render(<><Evidence order={order} /><OrderAction order={order} operation="decide" close={vi.fn()} saved={saved} /></>));
  expect(host.textContent).toContain("原创作品申请");
  await choose("approved");
  expect(document.body.textContent).toContain("授予账号 candidate 创作者资格");
  await click(button("提交审核决定"));
  expect(fetcher).toHaveBeenCalledWith("/api/v1/product/work-orders/creator-order/decide",
    expect.objectContaining({ body: JSON.stringify({ revision: 3, conclusion: "approved", reason: "" }) }));
  expect(saved).toHaveBeenCalledOnce();
});

test("客服审核展示本轮对话，审核通过和驳回均需处理意见", async () => {
  const order: Row = { id: "support-1", domain: "support", source: "support", case_id: "ticket-1", revision: 1,
    evidence: { subject: "付款失败", ticket_status: "open",
      messages: [{ id: "m1", text: "这是当时的凭证", author_role: "user" }] } };
  await act(async () => root.render(<Evidence order={order} />));
  expect(host.textContent).toContain("付款失败");
  expect(host.textContent).toContain("这是当时的凭证");
  await act(async () => root.render(<OrderAction order={order} operation="decide" close={vi.fn()} saved={vi.fn()} />));
  for (const conclusion of ["approved", "rejected"]) {
    await choose(conclusion);
    expect(button("提交审核决定").disabled).toBe(true);
    expect(document.body.textContent).toContain("更新原客服工单状态");
    expect(document.body.textContent).not.toMatch(/发放本轮生成结果|驳回本轮内容/);
    await edit(document.querySelector("textarea")!, "核实凭证后的意见");
    expect(button("提交审核决定").disabled).toBe(false);
    await edit(document.querySelector("textarea")!, "");
  }
});

test("积分工单显示申请人、目标和定点金额；按工单所属租户预选新建流程",async()=>{
  const order:Row={source:"credit_grant",domain:"credit_grant",account_id:"acc-b",tenant_id:"tenant-b",evidence:{
    applicant_id:"operator-a",account_name:"客户乙",amount_microcredits:1000001,reason:"补发积分"}};
  await act(async()=>root.render(<Evidence order={order}/>));
  for(const value of ["operator-a","客户乙 · acc-b","tenant-b","1.000001 积分","补发积分"])expect(host.textContent).toContain(value);
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({items:[],can_manage:true,actor_id:"root",create_tenant_id:null})));
  await act(async()=>root.render(<WorkflowPage initialDomain="credit_grant" initialSource="credit_grant" creditTenant="tenant-b"/>));
  await click(button("新建流程"));
  expect(document.querySelector<HTMLSelectElement>('[role=dialog] [data-slot=select-native]')?.value).toBe("credit_grant");
  expect(document.querySelector('[role=dialog]')?.textContent).toContain("流程所属租户　tenant-b");
  expect(document.querySelector('[role=dialog]')?.textContent).toContain("发放沙箱积分");
});

test.each([["creator","creator"],["review","publication"],["report","report"],["support","support"],["review","generation"]])(
  "new workflow from %s / %s preserves the work order's tenant and source",
  async (domain, source) => {
    let saved: Row | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") saved = JSON.parse(String(init.body));
      return Response.json({items:[],can_manage:true,actor_id:"root",create_tenant_id:null});
    }));
    await act(async () => root.render(<WorkflowPage initialDomain={domain} initialSource={source} createTenant="tenant-b" />));
    await click(button("新建流程"));
    expect(document.querySelector('[role=dialog]')?.textContent).toContain("流程所属租户　tenant-b");
    expect(button("保存草稿").disabled).toBe(false);
    await act(async () => document.querySelector<HTMLFormElement>("#workflow-editor")!.requestSubmit());
    expect(saved).toMatchObject({tenant_id:"tenant-b", domain, source});
  },
);
