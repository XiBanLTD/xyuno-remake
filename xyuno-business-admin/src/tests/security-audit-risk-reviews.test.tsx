// @vitest-environment jsdom
import { act, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "@/live/infra/api";
import { canDisposeRisk, riskDateSearch, canReviewRisk, RiskReviewsPage } from "@/live/security-audit-risk-reviews";
const state = vi.hoisted(() => ({
  profile: { role: "superadmin", permissions: [] as string[] },
  record: {
    id: "review1",
    audit_record_id: "a1",
    account_id: "acct1",
    tenant_id: "tenant1",
    state: "pending",
    direction: "input",
    revision: 3,
    counts_as_user_violation: true,
    evidence: { risk_level: "high", model_id: "model1", policy_ref: "policy1" },
    reason: "",
  },
  request: vi.fn(),
  paths: [] as string[],
  refresh: vi.fn(),
}));
const route = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  patch: vi.fn(),
  listeners: new Set<() => void>(),
  guards: new Set<() => boolean>(),
}));
vi.mock("@/live/infra/query", () => ({
  useQuery: () => {
    const query = useSyncExternalStore((listener) => { route.listeners.add(listener); return () => route.listeners.delete(listener); }, () => route.query);
    return [query, (patch: Record<string, string | undefined>) => {
      if ([...route.guards].some(guard => guard())) return;
      route.patch(patch);
      route.query = Object.fromEntries(Object.entries({ ...route.query, ...patch }).filter(([, value]) => value !== undefined)) as Record<string,string>;
      route.listeners.forEach(listener => listener());
    }];
  },
}));
vi.mock("@/live/auth/session", () => ({
  useAdmin: () => ({
    profile: state.profile,
    token: "token",
    target: { version: "v1" },
  }),
}));
vi.mock("@/live/infra/api", async (original) => ({
  ...(await original<object>()),
  adminRequest: state.request,
}));
vi.mock("@/live/security-audit-data", () => ({
  useAuditData: (path: string) => {
    state.paths.push(path);
    const [data, replace] = useState(
      path.includes("?") ? { items: [{ ...state.record, evidence: {
        input_attribution: (state.record.evidence as Record<string, unknown>).input_attribution,
        content_source: "conversation",
      } }] } : state.record,
    );
    return {
      data,
      replace,
      error: undefined,
      loading: false,
      refresh: state.refresh,
    };
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({}),
  useBlocker: ({ shouldBlockFn }: { shouldBlockFn: () => boolean }) => {
    useEffect(() => {
      route.guards.add(shouldBlockFn);
      return () => { route.guards.delete(shouldBlockFn); };
    }, [shouldBlockFn]);
    return { status: "idle", reset: () => {}, proceed: () => {} };
  },
  Link: ({ params, search, children }: any) => (
    <a href={"/" + params.module + "?" + new URLSearchParams(search)}>
      {children}
    </a>
  ),
}));
vi.mock("@/live/shared/lists/request-notification", () => ({
  RequestNotification: ({message}: {message?: string}) => message ? <p role="alert">{message}</p> : null,
}));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.profile = { role: "superadmin", permissions: [] };
  state.record = {
    id: "review1",
    audit_record_id: "a1",
    account_id: "acct1",
    tenant_id: "tenant1",
    state: "pending",
    direction: "input",
    revision: 3,
    counts_as_user_violation: true,
    evidence: { risk_level: "high", model_id: "model1", policy_ref: "policy1" },
    reason: "",
  };
  state.paths = [];
  state.refresh.mockReset();
  route.query = {};
  route.patch.mockReset();
  state.request.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = () => act(async () => root.render(<RiskReviewsPage />));
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
async function fill() {
  await act(async () => {
    const input = document.querySelector('[role="dialog"] textarea')!;
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(input, "人工理由");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
test("限制专岗且无权不读取队列", async () => {
  state.profile.role = "reviewer";
  await render();
  expect(state.paths).toHaveLength(0);
  expect(host.textContent).toContain("没有安全风险复核权限");
});
test("画像与人工账号处置指向实际路由并展示脱敏证据", async () => {
  state.record.state = "confirmed";
  Object.assign(state.record.evidence, { input_attribution: "current_user" });
  await render();
  expect(document.querySelector("a")?.getAttribute("href")).toBe(
    "/user-safety?account_id=acct1&tenant_id=tenant1",
  );
  await click(state.record.state === "pending" ? "查看与复核" : "查看详情");
  expect(document.body.textContent).toContain("原检测等级");
  expect(document.body.textContent).toContain("人工结论");
  expect(document.body.textContent).toContain("已复核");
  expect(document.body.textContent).toContain("model1");
  expect(document.body.textContent).toContain("policy1");
  expect(
    [...document.querySelectorAll("a")]
      .find((a) => a.textContent === "人工账号处置")
      ?.getAttribute("href"),
  ).toBe("/accounts?record=acct1&risk_review_id=review1&audit_record_id=a1&tenant_id=tenant1");
});
test("模型输出没有账号处置入口", async () => {
  state.record.state = "confirmed";
  state.record.direction = "output";
  await render();
  await click(state.record.state === "pending" ? "查看与复核" : "查看详情");
  expect(document.body.textContent).not.toContain("人工账号处置");
});
test("理由与revision提交，未知结果必须核实同一工单后才可再次操作", async () => {
  await render();
  await click(state.record.state === "pending" ? "查看与复核" : "查看详情");
  expect(button("确认风险").disabled).toBe(true);
  await fill();
  state.request.mockRejectedValueOnce(new Error("unknown"));
  await click("确认风险");
  expect(state.request.mock.calls[0].slice(1, 4)).toEqual([
    "product/security-audit/risk-reviews/review1/decision",
    "POST",
    { revision: 3, conclusion: "confirmed", reason: "人工理由" },
  ]);
  expect(button("确认风险").disabled).toBe(true);
  await click("取消");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  let resolve!: (value: any) => void;
  state.request.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await click("核实本工单最新结果");
  expect(button("确认风险").disabled).toBe(true);
  expect(state.request.mock.calls[1][1]).toBe(
    "product/security-audit/risk-reviews/review1",
  );
  await act(async () => resolve({ ...state.record, revision: 4 }));
  expect(button("确认风险").disabled).toBe(false);
  state.request.mockResolvedValueOnce({});
  await click("驳回风险");
  expect(state.request.mock.calls[2][3].revision).toBe(4);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("混合上下文不归因为用户违规且没有处置入口", async () => {
  state.record.state = "confirmed";
  state.record.counts_as_user_violation = false;
  Object.assign(state.record.evidence, { input_attribution: "mixed_context" });
  await render();
  await click(state.record.state === "pending" ? "查看与复核" : "查看详情");
  expect(document.body.textContent).toContain("混合上下文无法归因于当前用户");
  expect(document.body.textContent).not.toContain("人工账号处置");
});

test("关联审计精确筛选并返回原审计保留筛选", async () => {
  route.query = {
    audit_record_id: "guardrail:abc",
    audit_return_tab: "conversation",
    audit_q: "原查询",
    audit_page: "3",
  };
  await render();
  expect(state.paths[0]).toContain("audit_record_id=guardrail%3Aabc");
  await click("返回关联审计");
  expect(route.patch).toHaveBeenCalledWith({
    tab: "conversation",
    record_id: "guardrail:abc",
    audit_record_id: undefined,
    audit_return_tab: undefined,
  });
  expect(route.query.audit_q).toBe("原查询");
});

test("默认队列不传空账号，分页与账号租户审计筛选来自URL", async () => {
  await render();
  expect(state.paths[0]).toBe("/risk-reviews?page=1");
});
test("租户账号深链和页码传给实际接口", async () => {
  route.query = {
    account_id: "acct1",
    tenant_id: "tenant1",
    audit_record_id: "a1",
    risk_page: "2",
  };
  await render();
  expect(state.paths[0]).toBe(
    "/risk-reviews?page=1&account_id=acct1&tenant_id=tenant1&audit_record_id=a1",
  );
  expect((document.querySelector("input") as HTMLInputElement).value).toBe(
    "acct1",
  );
  await click("上一页");
  expect(button("上一页").disabled).toBe(true);
});

test("列表不推测未返回的检测等级，详情保留原检测证据", async () => {
  await render();
  expect(host.textContent).not.toContain("风险未确认");
  expect(host.textContent).not.toContain("高风险");
  expect(host.textContent).toContain("待人工复核");
  expect(host.textContent).toContain("尚未决定");
  await click("查看与复核");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("高风险");
});

test("详情未知检测等级保持中性", async () => {
  state.record.evidence.risk_level = "unrecognized";
  await render();
  expect(host.textContent).not.toContain("风险未确认");
  await click("查看与复核");
  const badge = [...document.querySelectorAll('[role="dialog"] [data-slot="badge"]')]
    .find((element) => element.textContent === "风险未确认");
  expect(badge?.getAttribute("data-tone")).toBe("neutral");
});

test("账号草稿只在明确提交时生效，刷新保留已生效条件", async () => {
  route.query = { account_id: "old", risk_page: "3" };
  await render();
  await act(async () => {
    const input = host.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "  new  ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => (host.querySelector('[aria-label="刷新"]') as HTMLButtonElement).click());
  expect(state.refresh).toHaveBeenCalledTimes(1);
  expect(route.patch).not.toHaveBeenCalled();
  expect(state.paths.at(-1)).toBe("/risk-reviews?page=3&account_id=old");
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(route.patch).toHaveBeenCalledWith({ account_id: "new", risk_page: undefined });
  expect(button("查询").type).toBe("submit");
  expect(host.querySelector('[aria-label="刷新"]')?.getAttribute('type')).toBe('button');
});


test("复核理由改回实际提交初值可关闭，多行编辑与继续编辑保留输入", async () => {
  await render();
  await click("查看与复核");
  await fill();
  const control = document.querySelector("textarea")!;
  await click("取消");
  expect(document.body.textContent).toContain("有未保存的修改");
  await click("继续编辑");
  expect(control.value).toBe("人工理由");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(control, "  ");
    control.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("取消");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("风险时间使用北京时间，待审无理由不重复显示只读占位", async () => {
  Object.assign(state.record, { created_at: "2026-12-15T00:02:03Z" });
  Object.assign(state.record.evidence, { request_time: "invalid" });
  await render();
  await click("查看与复核");
  expect(document.body.textContent).toContain("2026/12/15 08:02:03");
  expect(document.body.textContent).not.toContain("Invalid Date");
  expect(document.body.textContent).not.toContain("人工理由：尚未填写");
  expect(document.body.textContent).toContain("复核理由");
});

 test("队列保留长编号并在缺少租户时不提供画像入口", async () => {
  Object.assign(state.record, { tenant_id: "", audit_record_id: "audit-".repeat(40) });
  await render();
  const queue = host.querySelector('[aria-label="风险复核队列"]')!;
  expect(queue.querySelector("li")?.textContent).toContain("audit-".repeat(40));
  expect(queue.querySelector("p")?.textContent).toBe("acct1");
  expect(queue.textContent).toContain("人工结论");
  expect(queue.querySelector("a")).toBeNull();
});

test("URL工单编号刷新直接恢复详情并保留真实AI建议", async () => {
  route.query = { risk_review_id: "review1" };
  Object.assign(state.record.evidence, { suggestion: "block", allowed: false, policy_version: "policy-v7", operation_id: "operation-real", content: "禁止展示的原文" });
  await render();
  expect(state.paths).toContain("/risk-reviews/review1");
  const advice = document.querySelector('[aria-label="AI检测建议"]')!;
  expect(advice.textContent).toContain("处理建议：建议拦截");
  expect(advice.textContent).toContain("策略判定：策略拒绝");
  expect(advice.textContent).not.toContain("AI 建议：");
  expect(advice.querySelector("h3")?.className).toContain("sm:col-span-2");
  expect(document.body.textContent).toContain("policy-v7");
  expect(document.body.textContent).toContain("operation-real");
  expect(document.body.textContent).not.toContain("禁止展示的原文");
  await click("取消");
  expect(route.patch).toHaveBeenCalledWith({ risk_review_id: undefined });
});

test("来源审计不匹配时不展示其他工单及复核操作", async () => {
  route.query = { risk_review_id: "review1", audit_record_id: "other-audit" };
  await render();
  expect(document.body.textContent).toContain("工单与关联审计不匹配");
  expect(button("确认风险")).toBeUndefined();
});

test("独立详情跳关联审计保留返回工单编号", async () => {
  route.query = { risk_review_id: "review1" };
  Object.assign(state.record, { audit_record_id: "audit-real" });
  Object.assign(state.record.evidence, { card_id: "card-real" });
  await render();
  await click("查看关联审计");
  expect(route.patch).toHaveBeenCalledWith(expect.objectContaining({ tab: "card", record_id: "audit-real", risk_return_id: "review1", risk_review_id: undefined }));
});

test("跳关联审计先保护未保存理由，继续编辑不导航", async () => {
  route.query = { risk_review_id: "review1" };
  Object.assign(state.record, { audit_record_id: "audit-real" });
  await render();
  const input = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "待核实理由");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("查看关联审计");
  expect(document.body.textContent).toContain("有未保存的修改");
  expect(route.patch).not.toHaveBeenCalled();
  await click("继续编辑");
  expect(input.value).toBe("待核实理由");
  expect(route.patch).not.toHaveBeenCalled();
});

test("历史导航清除URL定位后不会重新弹出工单", async () => {
  await render();
  await click("查看与复核");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => { route.query = {}; route.listeners.forEach(listener => listener()); });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("来源审计返回不设置重复返回工单入口", async () => {
  route.query = { risk_review_id: "review1", audit_record_id: "a1", audit_return_tab: "conversation" };
  await render();
  const buttons = [...document.querySelectorAll('[role="dialog"] button')];
  await act(async () => (buttons.find(button => button.textContent === "返回关联审计") as HTMLButtonElement).click());
  expect(route.patch).toHaveBeenCalledWith(expect.objectContaining({ record_id: "a1", risk_return_id: undefined }));
});

test("账号或租户过滤不匹配不得操作，错误状态没有加载占位", async () => {
  route.query = { risk_review_id: "review1", account_id: "another-account", tenant_id: "other-tenant" };
  await render();
  expect(document.body.textContent).toContain("工单与关联审计不匹配");
  expect(document.body.textContent).not.toContain("正在读取复核工单");
  expect(button("确认风险")).toBeUndefined();
});

test("路由守卫在提交成功后同步放行关闭", async () => {
  route.query = { risk_review_id: "review1" };
  await render();
  await fill();
  expect([...route.guards].filter(guard => guard())).toHaveLength(1);
  state.request.mockResolvedValueOnce({});
  await click("驳回风险");
  expect(route.query.risk_review_id).toBeUndefined();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(state.request).toHaveBeenCalledTimes(1);
});

test("关联跳转放弃草稿只确认一次，继续编辑保留理由", async () => {
  route.query = { risk_review_id: "review1" };
  await render();
  await fill();
  await click("查看关联审计");
  await click("继续编辑");
  expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe("人工理由");
  await click("查看关联审计");
  await click("放弃修改");
  expect(route.query.risk_review_id).toBeUndefined();
  expect(route.query.record_id).toBe("a1");
  expect(document.body.textContent).not.toContain("放弃未保存的修改？");
});

test('账号处置严格归因权限与日期', () => {
 const base={id:'review-full',audit_record_id:'audit-full',account_id:'acct-full',tenant_id:'tenant-full',state:'confirmed',counts_as_user_violation:true,direction:'input',evidence:{input_attribution:'current_user',direction:'input'}};
 expect(canDisposeRisk(base,{role:'superadmin'})).toBe(true);
 for(const patch of [{evidence:null},{evidence:{input_attribution:'mixed_context'}},{evidence:{input_attribution:'current_user',direction:'output'}},{tenant_id:''},{account_id:' acct'},{state:'pending'},{counts_as_user_violation:false},{direction:'output'}]) expect(canDisposeRisk({...base,...patch},{role:'superadmin'})).toBe(false);
 expect(canDisposeRisk(base,{role:'reviewer'})).toBe(false);
 expect(canReviewRisk({role:'reviewer',permissions:['product.security-risk.review']})).toBe(false);
 expect(riskDateSearch('2026-10-01T18:00:00Z')).toEqual({start_date:'2026-10-02',end_date:'2026-10-02'});
 for(const time of [undefined,'bad','2026-10-01T18:00:00','2999-01-01T00:00:00Z']) expect(riskDateSearch(time)).toEqual({});
});

test.each([
 ['2026-12-16 16:31:39.475+08','2026-12-16'],
 ['2026-10-01 18:31:39.475123+00','2026-10-02'],
 ['2026-10-01 23:59:59.999999+08','2026-10-01'],
 ['2026-10-02 00:00:00.000001+08','2026-10-02'],
 ['2026-10-01T18:31:39.475123+0000','2026-10-02'],
 ['2026-10-01 18:31:39.475123+00:00','2026-10-02'],
])('PostgreSQL时区检测时间 %s 转北京日期', (time, day) => {
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-17T00:00:00Z'));
 try { expect(riskDateSearch(time)).toEqual({start_date:day,end_date:day}); } finally {vi.useRealTimers();}
});
test.each(['2026-10-01 18:31:39.475123','2026-10-01T18:31:39.475123','',null])('缺失时区不推断 %s', time => expect(riskDateSearch(time)).toEqual({}));

async function enterSupportCase(value: string) {
  const input = document.getElementById("risk-appeal-case") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const appealReceipt = () => ({
  ...state.record, state: "pending", revision: 4,
  appeals: [{
    support_case_id: "ticket_123", support_attempt_id: "ticket_123-v1",
    linked_by: "专岗甲", linked_at: "2026-12-17T09:00:00+08:00",
    prior_decision: {state: "confirmed", reviewer_id: "原复核员", reason: "原人工结论",
      decided_at: "2026-12-17T08:30:00+08:00"},
  }],
});

test("关联原账号和租户的客服案卷，成功后展示原决定及重新复核", async () => {
  state.record.state = "confirmed";
  await render();
  await click("查看详情");
  expect(button("关联申诉").disabled).toBe(true);
  await enterSupportCase("ticket_123");
  state.request.mockResolvedValueOnce(appealReceipt());
  await click("关联申诉");
  expect(state.request.mock.calls[0].slice(1, 4)).toEqual([
    "product/security-audit/risk-reviews/review1/appeal",
    "POST",
    {revision: 3, support_case_id: "ticket_123"},
  ]);
  expect(document.body.textContent).toContain("客服案卷 ticket_123");
  expect(document.body.textContent).toContain("原人工结论");
  expect(document.body.textContent).toContain("原复核员");
  expect(document.body.textContent).toContain("专岗甲");
  expect(document.querySelector("#risk-appeal-case")).toBeNull();
  expect(button("确认风险").disabled).toBe(true);
});

test("关联结果未知时只核实同一工单，收到相同回执后不重发", async () => {
  state.record.state = "confirmed";
  await render();
  await click("查看详情");
  await enterSupportCase("ticket_123");
  state.request.mockRejectedValueOnce(new Error("lost response"));
  await click("关联申诉");
  expect(button("关联申诉").disabled).toBe(true);
  await click("取消");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  state.request.mockResolvedValueOnce(appealReceipt());
  await click("核实本工单最新结果");
  expect(state.request.mock.calls).toHaveLength(2);
  expect(state.request.mock.calls[1].slice(1, 3)).toEqual([
    "product/security-audit/risk-reviews/review1", "GET",
  ]);
  expect(document.body.textContent).toContain("客服案卷 ticket_123");
  expect(document.querySelector("#risk-appeal-case")).toBeNull();
});

test("客服案卷跨账号结果拒绝且失去复核权限时立即隐去材料", async () => {
  state.record.state = "confirmed";
  await render();
  await click("查看详情");
  await enterSupportCase("ticket_123");
  state.request.mockRejectedValueOnce(new ApiError("未找到同一用户的复核工单及客服案卷。", 404));
  await click("关联申诉");
  expect(document.body.textContent).toContain("未找到同一用户");
  expect(document.querySelector<HTMLInputElement>("#risk-appeal-case")?.value).toBe("ticket_123");
  state.request.mockRejectedValueOnce(new ApiError("没有安全风险复核权限。", 403));
  await click("关联申诉");
  expect(document.body.textContent).toContain("没有安全风险复核权限");
  expect(document.querySelector("#risk-appeal-case")).toBeNull();
  expect(document.querySelector('[aria-label="AI检测建议"]')).toBeNull();
});

test("已关联客服案卷不发重复请求，放弃前仍可继续编辑", async () => {
  Object.assign(state.record, {state: "confirmed", appeals: appealReceipt().appeals});
  await render();
  await click("查看详情");
  await enterSupportCase("ticket_123");
  expect(button("关联申诉").disabled).toBe(true);
  expect(document.body.textContent).toContain("这个客服案卷已关联");
  expect(state.request).not.toHaveBeenCalled();
  await click("取消");
  expect(document.body.textContent).toContain("有未保存的修改");
  await click("继续编辑");
  expect(document.querySelector<HTMLInputElement>("#risk-appeal-case")?.value).toBe("ticket_123");
  await enterSupportCase("");
  await click("取消");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("关联回执如果属于其他租户，只能核实原工单", async () => {
  state.record.state = "confirmed";
  await render();
  await click("查看详情");
  await enterSupportCase("ticket_123");
  state.request.mockResolvedValueOnce({...appealReceipt(), tenant_id: "other"});
  await click("关联申诉");
  expect(document.body.textContent).toContain("申诉关联回执尚未确认");
  expect(document.body.textContent).not.toContain("原人工结论");
  expect(button("关联申诉").disabled).toBe(true);
  expect(button("核实本工单最新结果")).toBeDefined();
});
