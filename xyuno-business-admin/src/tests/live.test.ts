import { afterEach, expect, test, vi } from "vitest";
import { adminRequest, ApiError, decimal, decimalUnits } from "@/live/infra/api";
import { inviteMessage } from "@/live/domains/invitations/invite-content";
import { formSpec, visibleFields } from "@/live/shared/operations/forms";
afterEach(() => vi.unstubAllGlobals());
test("decimal amounts preserve six digits and reject unsafe or imprecise input", () => {
  expect(decimalUnits("9007199254.740991")).toBe(Number.MAX_SAFE_INTEGER);
  expect(decimal("9007199254740991")).toBe("9007199254.740991");
  expect(decimalUnits("0.000001")).toBe(1);
  expect(() => decimalUnits("9007199254.740992")).toThrow();
  expect(() => decimalUnits("0.0000001")).toThrow();
});
test("unknown writes retry the same identity; known success releases it; errors retain code and Retry-After", async () => {
  const ids: string[] = [];
  let attempt = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      ids.push(init.headers["Idempotency-Key"]);
      attempt++;
      if (attempt === 1) throw new Error("response lost");
      if (attempt === 2)
        return new Response(
          JSON.stringify({ code: "busy", data: null, message: "请等待" }),
          { status: 429, headers: { "Retry-After": "2" } },
        );
      return Response.json({ code: "ok", data: { id: "saved" }, message: "成功" });
    }),
  );
  await expect(
    adminRequest("admin-test", "product/cdk", "POST", { amount: 1 }),
  ).rejects.toMatchObject({ uncertain: true });
  try {
    await adminRequest("admin-test", "product/cdk", "POST", { amount: 1 });
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 429, code: "busy", retryAfter: "2" });
  }
  await expect(adminRequest("admin-test", "product/cdk", "POST", { amount: 1 })).resolves.toEqual({ id: "saved" });
  await adminRequest("admin-test", "product/cdk", "POST", { amount: 1 });
  expect(ids[0]).toBe(ids[1]);
  expect(ids[1]).toBe(ids[2]);
  expect(ids[3]).not.toBe(ids[2]);
});
test("non-JSON server failures retain HTTP status and unknown write identity", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response("Internal Server Error", { status: 500 }))
    .mockResolvedValueOnce(new Response("Bad Gateway", { status: 502 }))
    .mockResolvedValueOnce(Response.json({ id: "saved" }));
  vi.stubGlobal("fetch", fetcher);
  await expect(adminRequest("admin-proxy", "product/overview")).rejects.toMatchObject({
    message: "服务暂不可用（HTTP 500），请稍后重试。", status: 500, code: "invalid_response", uncertain: false,
  });
  await expect(adminRequest("admin-proxy", "product/cdk", "POST", { amount: 2 })).rejects.toMatchObject({ status: 502, uncertain: true });
  await adminRequest("admin-proxy", "product/cdk", "POST", { amount: 2 });
  expect(fetcher.mock.calls[1]?.[1].headers["Idempotency-Key"]).toBe(fetcher.mock.calls[2]?.[1].headers["Idempotency-Key"]);
});
test("actual form bodies match legacy business contracts", () => {
  let s = formSpec("catalog", "编辑", {
    id: "p",
    kind: "membership",
    name: "月卡",
    price: "1000001",
    config: { days: 30, label: "月" },
    beneficiary_id: "a",
    share_bps: 2500,
    enabled: true,
  });
  expect(s.method).toBe("PATCH");
  expect(s.body(s.initial)).toEqual({
    name: "月卡",
    kind: "membership",
    price: 1000001,
    config: { days: 30, label: "月" },
    beneficiary_id: "a",
    share_bps: 2500,
    enabled: true,
  });
  s = formSpec("invite-policy", "编辑", {
    tenant_id: "t",
    bind_reward: "1",
    conversation_reward: "2",
    enabled: true,
  });
  expect(s.body(s.initial)).toEqual({
    tenant_id: "t",
    bind_reward: 1,
    conversation_reward: 2,
    enabled: true,
  });
  s = formSpec("prices", "编辑", {
    model: "m",
    mode: "tokens",
    input_price: 1,
    output_price: 2,
    max_charge: 3,
    revision: 7,
    enabled: true,
  });
  expect(s.body(s.initial)).toEqual({
    model: "m",
    mode: "tokens",
    unit_price: 0,
    input_price: 1,
    output_price: 2,
    max_charge: 3,
    revision: 7,
    enabled: true,
  });
  s = formSpec("accounts", "启用账号", { id: "a" });
  expect(s.body(s.initial)).toEqual({
    status: "active",
    expected_status: "suspended",
  });
  s = formSpec("registration-invites", "删除邀请码", { id: "i", revision: 2 });
  expect(s.method).toBe("DELETE");
  expect(s.body(s.initial)).toEqual({ revision: 2 });
  s = formSpec("publications", "下架作品", {
    id: "p",
    publication_revision: 9,
  });
  expect(s.body({ reason: " 下架 " })).toEqual({ revision: 9, reason: "下架" });
  expect(s.confirm).toBe(true);
  s = formSpec("cdk", "生成兑换码");
  expect(s.body(s.initial)).toEqual({ amount: 100000000, max_uses: 1 });
});
test("configuration editing preserves exact original timestamps", () => {
  const starts = "2026-01-01T12:00:12.123Z",
    ends = "2027-01-01T12:00:12.123Z";
  const s = formSpec("activities", "编辑", {
    id: "a",
    title: "活动",
    starts_at: starts,
    ends_at: ends,
    primary_reward: 1,
    secondary_reward: 2,
  });
  expect(s.body(s.initial)).toMatchObject({
    starts_at: starts,
    ends_at: ends,
    primary_reward: 1,
    secondary_reward: 2,
  });
});

test("direct enable actions only patch enabled, and every rejection needs a reason", () => {
  for (const module of ["catalog", "activities"]) {
    const s = formSpec(module, "下架", { id: "item", enabled: true });
    expect(s.method).toBe("PATCH");
    expect(s.body(s.initial)).toEqual({ enabled: false });
    expect(formSpec(module, "上架", { id: "item" }).body({})).toEqual({
      enabled: true,
    });
  }
  for (const module of [
    "reviews",
    "creators",
    "participations",
    "withdrawals",
  ]) {
    expect(
      formSpec(module, "驳回", { id: "item" }).fields.find(
        (f) => f.key === "reason",
      )?.required,
    ).toBe(true);
  }
});


test("invite messages keep the individual code and require a selected rule for every creation", () => {
  const page = { policies: [{ tenant_id: "tenant-a" }] };
  for (const [action, count] of [["添加邀请码", 1], ["批量生成", 10]] as const) {
    const form = formSpec("registration-invites", action, page);
    expect(() => form.validate?.(form.body(form.initial))).toThrow("请选择邀请规则");
    expect(form.body({ ...form.initial, policy_tenant_id: "tenant-a", share_text: " 欢迎参加 🎉 " }))
      .toEqual({ count, policy_tenant_id: "tenant-a", share_text: "欢迎参加 🎉" });
  }
  const row = { id: "42", revision: 3, share_text: "加入内测 🥳", code: "ABCD-2345-EFGH-6789-JKLM" };
  const edit = formSpec("registration-invites", "编辑内容", row);
  expect(edit.body({ ...edit.initial, code: "changed", share_text: "新邀请 👋" }))
    .toEqual({ revision: 3, share_text: "新邀请 👋" });
  expect(inviteMessage(row)).toBe("加入内测 🥳\nABCD-2345-EFGH-6789-JKLM");
  expect(inviteMessage({ code: "HISTORICAL" })).toBe("欢迎参加内测 🎉\nHISTORICAL");
});

test("免费售价清除隐藏费率，灵芯无需输入 Token 费率", () => {
  const spec = formSpec("prices","编辑",{model:"qwen3.7-plus",mode:"per_success",unit_price:"3500000",max_charge:"4000000",revision:8,enabled:true});
  const free = {...spec.initial, mode:"free"};
  expect(visibleFields(spec, free).map(f=>f.key)).toEqual(["channel","model","mode","enabled"]);
  expect(visibleFields(spec,free).find(f=>f.key==="mode")?.options?.map(([m])=>m)).not.toContain("tokens");
  expect(spec.body(free)).toEqual({model:"qwen3.7-plus",mode:"free",unit_price:0,input_price:0,output_price:0,max_charge:0,revision:8,enabled:true});
});
