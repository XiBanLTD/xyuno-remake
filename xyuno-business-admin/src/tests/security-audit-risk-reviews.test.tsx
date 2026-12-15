// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RiskReviewsPage } from "@/live/security-audit-risk-reviews";
const state = vi.hoisted(() => ({
  profile: { role: "superadmin", permissions: [] as string[] },
  record: {
    id: "review1",
    account_id: "acct1",
    state: "pending",
    direction: "input",
    revision: 3,
    counts_as_user_violation: true,
    evidence: { risk_level: "high", model_id: "model1", policy_ref: "policy1" },
    reason: "",
  },
  request: vi.fn(),
  paths: [] as string[],
}));
const route = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  patch: vi.fn(),
}));
vi.mock("@/live/infra/query", () => ({
  useQuery: () => [route.query, route.patch],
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
      path.includes("?") ? { items: [state.record] } : state.record,
    );
    return {
      data,
      replace,
      error: undefined,
      loading: false,
      refresh: vi.fn(),
    };
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => undefined,
  Link: ({ params, search, children }: any) => (
    <a href={"/" + params.module + "?" + new URLSearchParams(search)}>
      {children}
    </a>
  ),
}));
vi.mock("@/live/shared/lists/request-notification", () => ({
  RequestNotification: () => null,
}));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.profile = { role: "superadmin", permissions: [] };
  state.record = {
    id: "review1",
    account_id: "acct1",
    state: "pending",
    direction: "input",
    revision: 3,
    counts_as_user_violation: true,
    evidence: { risk_level: "high", model_id: "model1", policy_ref: "policy1" },
    reason: "",
  };
  state.paths = [];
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
    const input = document.querySelector('[role="dialog"] input')!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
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
  await render();
  expect(document.querySelector("a")?.getAttribute("href")).toBe(
    "/user-safety?account_id=acct1&tenant_id=",
  );
  await click("查看与复核");
  expect(document.body.textContent).toContain("model1");
  expect(document.body.textContent).toContain("policy1");
  expect(
    [...document.querySelectorAll("a")]
      .find((a) => a.textContent === "人工账号处置")
      ?.getAttribute("href"),
  ).toBe("/accounts?record=acct1&tenant_id=");
});
test("模型输出没有账号处置入口", async () => {
  state.record.state = "confirmed";
  state.record.direction = "output";
  await render();
  await click("查看与复核");
  expect(document.body.textContent).not.toContain("人工账号处置");
});
test("理由与revision提交，未知结果必须核实同一工单后才可再次操作", async () => {
  await render();
  await click("查看与复核");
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
});

test("混合上下文不归因为用户违规且没有处置入口", async () => {
  state.record.state = "confirmed";
  state.record.counts_as_user_violation = false;
  Object.assign(state.record.evidence, { input_attribution: "mixed_context" });
  await render();
  await click("查看与复核");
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
    "/risk-reviews?page=2&account_id=acct1&tenant_id=tenant1&audit_record_id=a1",
  );
  expect((document.querySelector("input") as HTMLInputElement).value).toBe(
    "acct1",
  );
  await click("上一页");
  expect(route.patch).toHaveBeenCalledWith({ risk_page: "1" });
});
