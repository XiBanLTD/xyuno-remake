// @vitest-environment jsdom
// 四套请求客户端（adminRequest、authRequest、accountsRequest、AdminClient）的特征测试。
// 只锁定现有行为，包括看似不一致之处；合并为共享核心时这些断言不得改动。
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { invalidateReadSnapshots, readSnapshotGeneration } from "@xinyuzhou/admin-ui";
import { uncertainRequestMessage } from "@xinyuzhou/admin-ui/admin";
import { AdminClient, ApiError as ClientApiError } from "@xinyuzhou/admin-ui/communication/client";
import { adminTargets, getActiveTarget, getTargetEpoch, invalidateTargetRequests, selectAdminTarget, adminUsersBase } from "@/live/infra/target";
import { ApiError, adminRequest } from "@/live/infra/api";
import { authRequest } from "@/live/auth/admin-auth";
import { accountsRequest } from "@/live/domains/accounts/admin-accounts-api";

const v0 = { ...adminTargets[0], configured: true };
const v1 = adminTargets[1];
type Call = { url: string; init: RequestInit & { headers?: Record<string, string> } };
let calls: Call[] = [];
let events: CustomEvent[] = [];
const onUnauthorized = (event: Event) => events.push(event as CustomEvent);

/** 脚本化 fetch：每个元素是 Response、Error 或函数；超出脚本则复用最后一项。 */
type Step = Response | Error | ((call: Call) => Response | Promise<Response>);
function stubFetch(...steps: Step[]) {
  let index = 0;
  const fetcher = vi.fn(async (url: string, init: Call["init"]) => {
    const call = { url, init };
    calls.push(call);
    const step = steps[Math.min(index++, steps.length - 1)];
    if (step instanceof Error) throw step;
    const response = typeof step === "function" ? await step(call) : step;
    return typeof step === "function" ? response : response.clone();
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
/** 永不返回的 fetch，signal 中止后以 signal.reason 拒绝。 */
function hangingFetch() {
  const fetcher = vi.fn((url: string, init: Call["init"]) => new Promise<Response>((_, reject) => {
    calls.push({ url, init });
    const signal = init.signal as AbortSignal | undefined;
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const text = (body: string, status = 200) => new Response(body, { status });
const defined = (init: object) => Object.fromEntries(Object.entries(init).filter(([, value]) => value !== undefined));
const keys = (init: object) => Object.keys(defined(init)).sort();
const generationDelta = async (run: () => Promise<unknown>) => {
  const before = readSnapshotGeneration();
  await run().catch(() => undefined);
  return readSnapshotGeneration() - before;
};
async function failure<T = ApiError>(run: Promise<unknown>) {
  try { await run; } catch (error) { return error as T; }
  throw new Error("expected rejection");
}
/** 所有超时信号都必须是 30 秒，且至少创建过一次。 */
function expectOnly30s(timeout: { mock: { calls: unknown[][] } }) {
  expect(timeout.mock.calls.length).toBeGreaterThan(0);
  expect(new Set(timeout.mock.calls.map(call => call[0]))).toEqual(new Set([30000]));
}
function controllableTimeout() {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => controller.signal);
  return { timeout, expire: () => controller.abort(new DOMException("timed out", "TimeoutError")) };
}

beforeEach(() => {
  calls = [];
  events = [];
  selectAdminTarget(v1);
  window.addEventListener("business-admin-unauthorized", onUnauthorized);
});
afterEach(() => {
  window.removeEventListener("business-admin-unauthorized", onUnauthorized);
  selectAdminTarget(adminTargets[1]);
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** JSON.stringify 在 try 内执行：序列化失败与网络失败同样处理，且不发请求。 */
const circular = () => { const body: Record<string, unknown> = {}; body.self = body; return body as never; };

describe("目标读取登记", () => {
  test.each([
    ["adminRequest", () => adminRequest("t", "product/release")],
    ["authRequest", () => authRequest("config", "GET")],
    ["accountsRequest", () => accountsRequest("t", "/release")],
  ])("%s 的 GET 结束后（成功或失败）登记已释放，之后切换目标不会中止其信号", async (_, run) => {
    stubFetch(json({}), new TypeError("net"));
    await run();
    await run().catch(() => undefined);
    selectAdminTarget(v0);
    expect(calls.map(call => (call.init.signal as AbortSignal).aborted)).toEqual([false, false]);
  });
});

describe("adminRequest", () => {
  test("请求体序列化失败：无 operationKey 时指纹计算先抛出原始 TypeError，有 operationKey 时按网络错误处理；都不发请求", async () => {
    const fetcher = stubFetch(json({}));
    expect(await failure<unknown>(adminRequest("t", "product/circular", "POST", circular()))).toBeInstanceOf(TypeError);
    expect(await failure(adminRequest("t", "product/circular", "POST", circular(), "key-1"))).toMatchObject({ code: "network_error", status: 0, uncertain: true });
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("GET 请求形态：URL、头、凭据、redirect、缓存与 30 秒超时", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    stubFetch(json({ ok: true }));
    expect(await adminRequest(" tok ", "product/overview")).toEqual({ ok: true });
    const { url, init } = calls[0];
    expect(url).toBe(v1.productBase + "product/overview");
    expect(defined(init)).toMatchObject({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
    expect(keys(init)).toEqual(["cache", "credentials", "headers", "method", "redirect", "signal"]);
    expect(init.headers).toEqual({ Authorization: "Bearer tok", "Content-Type": "application/json" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expectOnly30s(timeout);
  });

  test("POST 请求形态：JSON 体、Idempotency-Key，写请求使用 30 秒超时而非目标读取信号", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    stubFetch(json({ done: true }));
    await adminRequest("tok", "product/shape-post", "POST", { a: 1 });
    const { init } = calls[0];
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"a":1}');
    expect(init.headers!["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    expectOnly30s(timeout);
  });

  test("空 body 的写请求不发送 body，但仍带幂等键；GET 无幂等键", async () => {
    stubFetch(json({}));
    await adminRequest("tok", "product/shape-empty", "POST");
    expect(calls[0].init.body).toBeUndefined();
    expect(calls[0].init.headers!["Idempotency-Key"]).toBeTruthy();
    await adminRequest("tok", "product/shape-empty");
    expect(calls[1].init.headers).not.toHaveProperty("Idempotency-Key");
  });

  test("只有 undefined 才不发送 body，null 也会序列化", async () => {
    stubFetch(json({}));
    await adminRequest("tok", "product/null-body", "POST", null as never, "key-null");
    expect(calls[0].init.body).toBe("null");
  });

  test("v0 目标凭据为 omit", async () => {
    selectAdminTarget(v0);
    stubFetch(json({}));
    await adminRequest("tok", "product/session", "GET", undefined, undefined, v0);
    expect(calls[0].url).toBe(v0.productBase + "product/session");
    expect(calls[0].init.credentials).toBe("omit");
    expect(calls[0].init.redirect).toBe("error");
  });

  test("成功信封需同时有字符串 code、message 与 data 键才解包", async () => {
    stubFetch(
      json({ code: "ok", message: "成功", data: { a: 1 } }),
      json({ code: "ok", data: { a: 2 } }),
      json({ code: "ok", message: "x", data: null }),
      json([1, 2]),
    );
    expect(await adminRequest("t", "product/env-1")).toEqual({ a: 1 });
    expect(await adminRequest("t", "product/env-2")).toEqual({ code: "ok", data: { a: 2 } });
    expect(await adminRequest("t", "product/env-3")).toEqual({});
    expect(await adminRequest("t", "product/env-4")).toEqual({});
  });

  test("operationKey 优先作为幂等键，且不记录指纹", async () => {
    stubFetch(json({}, 500), json({}));
    await adminRequest("tok", "product/opkey", "POST", { a: 1 }, "fixed-key").catch(() => undefined);
    await adminRequest("tok", "product/opkey", "POST", { a: 1 }, "fixed-key");
    expect(calls.map(call => call.init.headers!["Idempotency-Key"])).toEqual(["fixed-key", "fixed-key"]);
  });

  test("无 operationKey 时结果未知的失败后相同请求复用幂等键，已知失败后换新键", async () => {
    stubFetch(json({}, 503), json({ error: { message: "bad", code: "bad" } }, 400), json({}, 200));
    await adminRequest("tok", "product/retry", "POST", { a: 1 }).catch(() => undefined);
    await adminRequest("tok", "product/retry", "POST", { a: 1 }).catch(() => undefined);
    await adminRequest("tok", "product/retry", "POST", { a: 1 });
    const [first, second, third] = calls.map(call => call.init.headers!["Idempotency-Key"]);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  test("指纹包含去空白后的 token、路径、方法与 body", async () => {
    stubFetch(json({}, 503));
    await adminRequest("tok", "product/fp", "POST", { a: 1 }).catch(() => undefined);
    await adminRequest(" tok ", "product/fp", "POST", { a: 1 }).catch(() => undefined);
    await adminRequest("tok", "product/fp", "POST", { a: 2 }).catch(() => undefined);
    await adminRequest("tok", "product/fp", "PATCH", { a: 1 }).catch(() => undefined);
    const keysSeen = calls.map(call => call.init.headers!["Idempotency-Key"]);
    expect(keysSeen[1]).toBe(keysSeen[0]);
    expect(new Set(keysSeen).size).toBe(3);
  });

  test("业务错误信封：code、message、status、details，结果已知", async () => {
    stubFetch(json({ code: "conflict_x", message: "冲突", data: null }, 400));
    const error = await failure(adminRequest("t", "product/err-env", "POST", {}));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ message: "冲突", status: 400, code: "conflict_x", details: { code: "conflict_x", message: "冲突" }, uncertain: false, retryAfter: "" });
  });

  test("非信封错误取 error 对象，缺 message 用默认文案", async () => {
    stubFetch(json({ error: { code: "forbidden", message: "无权限", extra: 1 } }, 403), json({}, 422));
    expect(await failure(adminRequest("t", "product/err-a"))).toMatchObject({ message: "无权限", status: 403, code: "forbidden", details: { extra: 1 } });
    expect(await failure(adminRequest("t", "product/err-b"))).toMatchObject({ message: "管理操作失败", status: 422, code: "", details: {} });
  });

  test("X-Current-Revision 仅数字写入 details.revision；Retry-After 原样保留", async () => {
    stubFetch(
      json({ error: { code: "revision_conflict", message: "m" } }, 409, { "X-Current-Revision": "12", "Retry-After": "7" }),
      json({ error: { code: "c", message: "m" } }, 409, { "X-Current-Revision": "12a" }),
    );
    expect(await failure(adminRequest("t", "product/rev-a", "POST", {}))).toMatchObject({ details: { revision: 12 }, retryAfter: "7" });
    expect((await failure(adminRequest("t", "product/rev-b", "POST", {}))).details).not.toHaveProperty("revision");
  });

  test.each([
    [500, true], [502, true], [408, true], [409, true], [429, true], [400, false], [404, false], [401, false],
  ])("POST HTTP %i 的 uncertain=%s，GET 恒为 false", async (status, uncertain) => {
    stubFetch(json({ error: { message: "m", code: "c" } }, status));
    const write = await failure(adminRequest("t", "product/status-w-" + status, "POST", { s: status }));
    expect(write.uncertain).toBe(uncertain);
    const read = await failure(adminRequest("t", "product/status-r-" + status));
    expect(read.uncertain).toBe(false);
    expect(read.message).toBe("m");
  });

  test("uncertain 文案：409、429 不追加待核实提示，其他结果未知追加", async () => {
    stubFetch(json({ error: { message: "m" } }, 409), json({ error: { message: "m" } }, 429), json({ error: { message: "m" } }, 500));
    expect((await failure(adminRequest("t", "product/msg-a", "POST", {}))).message).toBe("m");
    expect((await failure(adminRequest("t", "product/msg-b", "POST", {}))).message).toBe("m");
    expect((await failure(adminRequest("t", "product/msg-c", "POST", {}))).message).toBe(uncertainRequestMessage("m", true));
  });

  test("成功后指纹清除：同请求再次发起使用新幂等键", async () => {
    stubFetch(json({}), json({}));
    await adminRequest("tok", "product/clear", "POST", { a: 1 });
    await adminRequest("tok", "product/clear", "POST", { a: 1 });
    expect(calls[1].init.headers!["Idempotency-Key"]).not.toBe(calls[0].init.headers!["Idempotency-Key"]);
  });

  test("401：派发 business-admin-unauthorized（原始 token、目标 id、epoch）后仍抛出错误", async () => {
    stubFetch(json({ error: { message: "过期", code: "unauthorized" } }, 401));
    const epoch = getTargetEpoch();
    const error = await failure(adminRequest(" tok ", "product/session"));
    expect(error).toMatchObject({ status: 401, code: "unauthorized", message: "过期" });
    expect(events).toHaveLength(1);
    expect(events[0].detail).toEqual({ token: " tok ", targetId: v1.id, epoch });
  });

  test("401 且响应体不是 JSON：先派发事件再抛 invalid_response", async () => {
    stubFetch(text("nope", 401));
    const error = await failure(adminRequest("tok", "product/session"));
    expect(events).toHaveLength(1);
    expect(error).toMatchObject({ status: 401, code: "invalid_response", message: "无法读取服务响应。" });
  });

  test("网络错误：GET 结果已知，写请求结果未知", async () => {
    stubFetch(new TypeError("fetch failed"));
    const read = await failure(adminRequest("t", "product/net-r"));
    expect(read).toMatchObject({ message: "未收到服务响应。", status: 0, code: "network_error", details: {}, uncertain: false });
    const write = await failure(adminRequest("t", "product/net-w", "POST", {}));
    expect(write).toMatchObject({ status: 0, code: "network_error", uncertain: true, message: uncertainRequestMessage("未收到服务响应。", true) });
  });

  test("redirect 被 redirect:error 拒绝时表现为网络错误", async () => {
    stubFetch(new TypeError("redirect mode is set to error"));
    expect(await failure(adminRequest("t", "product/redirect", "POST", {}))).toMatchObject({ code: "network_error", uncertain: true });
    expect(calls[0].init.redirect).toBe("error");
  });

  test("非 JSON 响应：5xx 与其他状态使用不同文案，写请求结果未知，状态码保留", async () => {
    stubFetch(text("<html>", 502), text("<html>", 200), text("", 404));
    expect(await failure(adminRequest("t", "product/nj-a"))).toMatchObject({ message: "服务暂不可用（HTTP 502），请稍后重试。", status: 502, code: "invalid_response", uncertain: false });
    expect(await failure(adminRequest("t", "product/nj-b", "POST", {}))).toMatchObject({ status: 200, code: "invalid_response", uncertain: true });
    expect(await failure(adminRequest("t", "product/nj-c"))).toMatchObject({ message: "无法读取服务响应。", status: 404 });
  });

  test("非 JSON 响应不清除幂等指纹，重试沿用同一键", async () => {
    stubFetch(text("<html>", 200));
    await adminRequest("tok", "product/nj-key", "POST", { a: 1 }).catch(() => undefined);
    await adminRequest("tok", "product/nj-key", "POST", { a: 1 }).catch(() => undefined);
    expect(calls[1].init.headers!["Idempotency-Key"]).toBe(calls[0].init.headers!["Idempotency-Key"]);
  });

  test("外部 AbortSignal 与 30 秒超时合并，外部中止后表现为网络错误", async () => {
    hangingFetch();
    const controller = new AbortController();
    const pending = failure(adminRequest("t", "product/abort", "GET", undefined, undefined, v1, controller.signal));
    expect(calls[0].init.signal).not.toBe(controller.signal);
    controller.abort();
    expect(await pending).toMatchObject({ code: "network_error", uncertain: false });
    expect((calls[0].init.signal as AbortSignal).aborted).toBe(true);
  });

  test("未传外部 signal 时 GET 使用目标读取信号（切换目标即中止）", async () => {
    hangingFetch();
    const pending = failure(adminRequest("t", "product/read-abort"));
    selectAdminTarget(v0);
    expect(await pending).toMatchObject({ code: "network_error", uncertain: false });
  });

  test("超时到期：GET 为已知失败，写请求为结果未知", async () => {
    const clock = controllableTimeout();
    hangingFetch();
    const read = failure(adminRequest("t", "product/timeout-r"));
    const write = failure(adminRequest("t", "product/timeout-w", "POST", {}));
    clock.expire();
    expect(await read).toMatchObject({ code: "network_error", uncertain: false });
    expect(await write).toMatchObject({ code: "network_error", uncertain: true });
    expectOnly30s(clock.timeout);
  });

  test("前置检查：目标已切换、未配置、v0 不支持的路径都不发请求", async () => {
    const fetcher = stubFetch(json({}));
    expect(await failure(adminRequest("t", "product/x", "GET", undefined, undefined, v0))).toMatchObject({ code: "stale_target", status: 0, message: "当前管理目标已切换。" });
    const unconfigured = { ...v1, configured: false };
    selectAdminTarget(unconfigured);
    expect(await failure(adminRequest("t", "product/x", "GET", undefined, undefined, unconfigured))).toMatchObject({ code: "target_unconfigured", status: 503 });
    selectAdminTarget(v0);
    expect(await failure(adminRequest("t", "product/work-orders/ensure-review", "POST", {}, undefined, v0))).toMatchObject({ code: "legacy_unsupported", status: 403 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("响应后目标 epoch 变化：成功与失败都变为 stale_target，且不派发 401 事件", async () => {
    stubFetch(() => { invalidateTargetRequests(); return json({ ok: 1 }); });
    expect(await failure(adminRequest("t", "product/stale-a", "POST", {}))).toMatchObject({ code: "stale_target", status: 0 });
    stubFetch(() => { invalidateTargetRequests(); return json({ error: { message: "m" } }, 401); });
    expect(await failure(adminRequest("t", "product/stale-b", "POST", {}))).toMatchObject({ code: "stale_target" });
    expect(events).toHaveLength(0);
  });

  test("解析响应体期间 epoch 变化：成功变为 stale_target，业务错误仍抛原错误", async () => {
    const slow = (body: unknown, status: number) => () => {
      const response = json(body, status);
      vi.spyOn(response, "json").mockImplementation(async () => { invalidateTargetRequests(); return body; });
      return response;
    };
    stubFetch(slow({ ok: 1 }, 200));
    expect(await failure(adminRequest("t", "product/slow-a", "POST", {}))).toMatchObject({ code: "stale_target", status: 0 });
    stubFetch(slow({ error: { message: "m" } }, 400));
    expect(await failure(adminRequest("t", "product/slow-b", "POST", {}))).toMatchObject({ message: "m", status: 400 });
  });

  test("读取快照失效：写请求发起前与结束后各一次，GET 不失效，前置检查失败只一次", async () => {
    stubFetch(json({}));
    expect(await generationDelta(() => adminRequest("t", "product/inv-w", "POST", {}))).toBe(2);
    expect(await generationDelta(() => adminRequest("t", "product/inv-r"))).toBe(0);
    expect(await generationDelta(() => adminRequest("t", "product/x", "POST", {}, undefined, v0))).toBe(1);
    stubFetch(new TypeError("net"));
    expect(await generationDelta(() => adminRequest("t", "product/inv-n", "POST", {}))).toBe(2);
  });
});

describe("authRequest", () => {
  test("请求体序列化失败按网络错误处理（写请求结果未知），不发请求", async () => {
    const fetcher = stubFetch(json({}));
    expect(await failure(authRequest("reauth", "POST", "t", circular()))).toMatchObject({ message: uncertainRequestMessage("未收到认证服务响应。", true), status: 0, uncertain: true });
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("GET 无 token 无 body：只有 credentials，无 Authorization、Content-Type 与 redirect", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    stubFetch(json({ methods: { sms: true } }));
    expect(await authRequest("config", "GET")).toEqual({ methods: { sms: true } });
    const { url, init } = calls[0];
    expect(url).toBe(v1.authBase + "config");
    expect(defined(init)).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store" });
    expect(keys(init)).toEqual(["cache", "credentials", "headers", "method", "signal"]);
    expect(init.headers).toEqual({});
    expectOnly30s(timeout);
  });

  test("token 原样放入 Authorization（不去空白），有 body 才带 Content-Type", async () => {
    stubFetch(json({}));
    await authRequest("reauth", "POST", " tok ", { password: "p" });
    expect(calls[0].init.headers).toEqual({ Authorization: "Bearer  tok ", "Content-Type": "application/json" });
    expect(calls[0].init.body).toBe('{"password":"p"}');
    await authRequest("logout", "POST", "tok");
    expect(calls[1].init.headers).toEqual({ "X-XYUNO-Business-Session": "1", Authorization: "Bearer tok" });
    expect(calls[1].init.body).toBeUndefined();
  });

  test("浏览器会话头：POST login/*、me、logout，以及带 new_password 的 profile", async () => {
    stubFetch(json({}));
    for (const [path, method, body] of [
      ["login/password", "POST", { u: 1 }], ["login/sms", "POST", { u: 1 }], ["me", "POST", undefined], ["logout", "POST", undefined],
      ["profile", "POST", { new_password: "x" }], ["profile", "POST", { name: "x" }], ["profile", "GET", undefined],
      ["me", "GET", undefined], ["reauth", "POST", { password: "p" }], ["sms/challenges", "POST", { phone: "1" }], ["login", "POST", {}],
    ] as const) await authRequest(path, method, undefined, body);
    expect(calls.map(call => "X-XYUNO-Business-Session" in call.init.headers!)).toEqual([true, true, true, true, true, false, false, false, false, false, false]);
  });

  test("空对象 body 也会发送，只有 undefined 不发送", async () => {
    stubFetch(json({}));
    await authRequest("reauth", "POST", "tok", {});
    expect(calls[0].init.body).toBe("{}");
    expect(calls[0].init.headers).toHaveProperty("Content-Type");
  });

  test("成功信封：有字符串 code 与 data 键即解包（不要求 message）", async () => {
    stubFetch(json({ code: "ok", data: { token: "t" } }), json({ code: 0, data: { token: "t" } }), json({ session_token: "s" }));
    expect(await authRequest("me", "GET")).toEqual({ token: "t" });
    expect(await authRequest("me", "GET")).toEqual({ code: 0, data: { token: "t" } });
    expect(await authRequest("me", "GET")).toEqual({ session_token: "s" });
  });

  test("204 返回空对象，不读取 body", async () => {
    stubFetch(new Response(null, { status: 204 }));
    expect(await authRequest("logout", "POST", "tok")).toEqual({});
  });

  test.each([
    [401, "凭据无效或已过期。"], [403, "此账号没有运营管理权限。"], [400, "认证服务暂不可用，请稍后重试。"], [500, "认证服务暂不可用，请稍后重试。"],
  ])("HTTP %i 使用固定文案，忽略响应体", async (status, message) => {
    stubFetch(json({ error: { message: "来自服务端" } }, status));
    const error = await failure(authRequest("reauth", "POST", "tok", { p: 1 }));
    expect(error).toMatchObject({ message: status >= 500 ? uncertainRequestMessage(message, true) : message, status, code: "", details: {}, retryAfter: "" });
  });

  test("429 文案按 Retry-After 区分，且 retryAfter 保留；无头时为空串", async () => {
    stubFetch(json({}, 429, { "Retry-After": "30" }), json({}, 429));
    expect(await failure(authRequest("config", "GET"))).toMatchObject({ message: "请求过于频繁，请在 30 秒后重试。", retryAfter: "30", uncertain: false });
    expect(await failure(authRequest("config", "GET"))).toMatchObject({ message: "请求过于频繁，请稍后重试。", retryAfter: "" });
  });

  test("uncertain：仅写请求且 5xx 或 408；409、429、4xx 为已知", async () => {
    for (const [status, expected] of [[500, true], [503, true], [408, true], [409, false], [429, false], [400, false]] as const) {
      stubFetch(json({}, status));
      expect((await failure(authRequest("reauth", "POST", "tok", { p: 1 }))).uncertain).toBe(expected);
      expect((await failure(authRequest("config", "GET"))).uncertain).toBe(false);
    }
  });

  test("profile 失败时读取 error.message；响应体不可读则退回固定文案", async () => {
    stubFetch(json({ error: { message: "密码强度不足" } }, 400), text("<html>", 400), json({ error: { message: "x" } }, 403));
    expect((await failure(authRequest("profile", "POST", "tok", { new_password: "1" }))).message).toBe("密码强度不足");
    expect((await failure(authRequest("profile", "POST", "tok", { name: "1" }))).message).toBe("认证服务暂不可用，请稍后重试。");
    expect((await failure(authRequest("profile", "GET", "tok"))).message).toBe("x");
  });

  test("401 事件仅在带 token 的 profile 请求上派发", async () => {
    stubFetch(json({}, 401));
    await failure(authRequest("profile", "GET", "tok"));
    expect(events.map(event => event.detail)).toEqual([{ token: "tok", targetId: v1.id, epoch: getTargetEpoch() }]);
    await failure(authRequest("profile", "GET"));
    await failure(authRequest("me", "GET", "tok"));
    await failure(authRequest("reauth", "POST", "tok", {}));
    expect(events).toHaveLength(1);
  });

  test("网络错误：文案固定、code 为空串，写请求结果未知", async () => {
    stubFetch(new TypeError("fetch failed"));
    expect(await failure(authRequest("config", "GET"))).toMatchObject({ message: "未收到认证服务响应。", status: 0, code: "", uncertain: false });
    expect(await failure(authRequest("reauth", "POST", "t", {}))).toMatchObject({ status: 0, code: "", uncertain: true });
  });

  test("成功但响应体不是 JSON：保留状态码，写请求结果未知", async () => {
    stubFetch(text("<html>", 200));
    expect(await failure(authRequest("config", "GET"))).toMatchObject({ message: "无法读取认证服务响应。", status: 200, code: "", uncertain: false });
    expect(await failure(authRequest("reauth", "POST", "t", {}))).toMatchObject({ status: 200, uncertain: true });
  });

  test("没有 redirect 选项且不接受外部 signal；GET 用目标读取信号，POST 用 30 秒超时", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    stubFetch(json({}));
    await authRequest("reauth", "POST", "t", {});
    expect(calls[0].init).not.toHaveProperty("redirect");
    expectOnly30s(timeout);
  });

  test("GET 在切换目标时被中止，表现为网络错误；超时到期同样", async () => {
    hangingFetch();
    const pending = failure(authRequest("config", "GET"));
    selectAdminTarget(v0);
    expect(await pending).toMatchObject({ message: "未收到认证服务响应。", uncertain: false });
    selectAdminTarget(v1);
    const clock = controllableTimeout();
    const write = failure(authRequest("reauth", "POST", "t", {}));
    clock.expire();
    expect(await write).toMatchObject({ uncertain: true });
  });

  test("前置检查：非 v1 或目标已切换 → target_auth_unsupported，不发请求", async () => {
    const fetcher = stubFetch(json({}));
    expect(await failure(authRequest("me", "POST", "t", undefined, v0))).toMatchObject({ code: "target_auth_unsupported", status: 403 });
    selectAdminTarget(v0);
    expect(await failure(authRequest("me", "POST", "t"))).toMatchObject({ code: "target_auth_unsupported", status: 403 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("响应后 epoch 变化：成功与失败都变为 stale_target，不派发 401 事件", async () => {
    stubFetch(() => { invalidateTargetRequests(); return json({ ok: 1 }); });
    expect(await failure(authRequest("config", "GET"))).toMatchObject({ code: "stale_target", status: 0 });
    stubFetch(() => { invalidateTargetRequests(); return json({}, 401); });
    expect(await failure(authRequest("profile", "GET", "tok"))).toMatchObject({ code: "stale_target" });
    expect(events).toHaveLength(0);
  });

  test("解析响应体期间 epoch 变化：成功变为 stale_target", async () => {
    stubFetch(() => {
      const response = json({ ok: 1 });
      vi.spyOn(response, "json").mockImplementation(async () => { invalidateTargetRequests(); return { ok: 1 }; });
      return response;
    });
    expect(await failure(authRequest("config", "GET"))).toMatchObject({ code: "stale_target", status: 0 });
  });

  test("不触碰读取快照", async () => {
    stubFetch(json({}));
    expect(await generationDelta(() => authRequest("reauth", "POST", "t", {}))).toBe(0);
    expect(await generationDelta(() => authRequest("me", "POST", "t"))).toBe(0);
  });
});

describe("accountsRequest", () => {
  test("请求体序列化失败按读取失败处理（写请求结果未知），不发请求", async () => {
    const fetcher = stubFetch(json({}));
    expect(await failure(accountsRequest("t", "", circular()))).toMatchObject({ message: uncertainRequestMessage("未能读取管理员服务响应。", true), status: 0, uncertain: true });
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("GET：Authorization 不去空白，无 Content-Type、credentials、redirect", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    stubFetch(json({ items: [] }));
    expect(await accountsRequest(" tok ", "?page=1")).toEqual({ items: [] });
    const { url, init } = calls[0];
    expect(url).toBe(adminUsersBase + "?page=1");
    expect(defined(init)).toMatchObject({ method: "GET", cache: "no-store" });
    expect(keys(init)).toEqual(["cache", "headers", "method", "signal"]);
    expect(init.headers).toEqual({ Authorization: "Bearer  tok " });
    expectOnly30s(timeout);
  });

  test("有 body 即写：默认 POST，可改 PATCH；空对象也是写", async () => {
    stubFetch(json({}));
    await accountsRequest("tok", "", { a: 1 });
    await accountsRequest("tok", "/x", { a: 1 }, undefined, "PATCH");
    await accountsRequest("tok", "/x/sessions/revoke-all", {});
    expect(calls.map(call => call.init.method)).toEqual(["POST", "PATCH", "POST"]);
    expect(calls[0].init.body).toBe('{"a":1}');
    expect(calls[2].init.body).toBe("{}");
    expect(calls[0].init.headers).toEqual({ Authorization: "Bearer tok", "Content-Type": "application/json" });
  });

  test("method 参数在没有 body 时被忽略，仍为 GET", async () => {
    stubFetch(json({}));
    await accountsRequest("tok", "/x", undefined, undefined, "PATCH");
    expect(calls[0].init.method).toBe("GET");
  });

  test("成功响应原样返回，不解包信封", async () => {
    stubFetch(json({ code: "ok", message: "x", data: { a: 1 } }), json([1, 2]));
    expect(await accountsRequest("t", "/a")).toEqual({ code: "ok", message: "x", data: { a: 1 } });
    expect(await accountsRequest("t", "/b")).toEqual({});
  });

  test("错误：取 error.message 与 error.code，details 恒为空，Retry-After 保留", async () => {
    stubFetch(json({ error: { message: "已存在", code: "duplicate", extra: 1 } }, 409, { "Retry-After": "3" }), json({}, 400));
    expect(await failure(accountsRequest("t", "", { a: 1 }))).toMatchObject({ message: "已存在", status: 409, code: "duplicate", details: {}, uncertain: false, retryAfter: "3" });
    expect(await failure(accountsRequest("t", "/y"))).toMatchObject({ message: "管理员服务请求失败。", status: 400, code: "", retryAfter: "" });
  });

  test("uncertain：仅写请求且 5xx 或 408；409、429 为已知", async () => {
    for (const [status, expected] of [[500, true], [504, true], [408, true], [409, false], [429, false], [400, false]] as const) {
      stubFetch(json({ error: { message: "m" } }, status));
      expect((await failure(accountsRequest("t", "", { a: 1 }))).uncertain).toBe(expected);
      expect((await failure(accountsRequest("t", "/r"))).uncertain).toBe(false);
    }
  });

  test("响应体不是 JSON（含 5xx）：与网络错误相同，状态码为 0", async () => {
    stubFetch(text("<html>", 502), text("ok", 200));
    expect(await failure(accountsRequest("t", "/a"))).toMatchObject({ message: "未能读取管理员服务响应。", status: 0, code: "", uncertain: false });
    expect(await failure(accountsRequest("t", "", { a: 1 }))).toMatchObject({ status: 0, uncertain: true });
  });

  test("网络错误：写请求结果未知，GET 已知", async () => {
    stubFetch(new TypeError("fetch failed"));
    expect(await failure(accountsRequest("t", "/a"))).toMatchObject({ message: "未能读取管理员服务响应。", status: 0, uncertain: false });
    expect(await failure(accountsRequest("t", "", { a: 1 }))).toMatchObject({ status: 0, uncertain: true });
  });

  test("401：派发事件（原始 token）并抛出；legacy 认证模式不派发", async () => {
    stubFetch(json({ error: { message: "过期", code: "unauthorized" } }, 401));
    const epoch = getTargetEpoch();
    expect(await failure(accountsRequest("tok", "/a"))).toMatchObject({ status: 401, code: "unauthorized", message: "过期" });
    expect(events.map(event => event.detail)).toEqual([{ token: "tok", targetId: v1.id, epoch }]);
    vi.stubEnv("VITE_ADMIN_AUTH_MODE", "legacy");
    await failure(accountsRequest("tok", "/a"));
    expect(events).toHaveLength(1);
  });

  test("外部 signal 与 30 秒超时合并；GET 另受目标切换中止", async () => {
    hangingFetch();
    const controller = new AbortController();
    const pending = failure(accountsRequest("t", "/a", undefined, controller.signal));
    expect(calls[0].init.signal).not.toBe(controller.signal);
    controller.abort();
    expect(await pending).toMatchObject({ message: "未能读取管理员服务响应。", uncertain: false });
    const read = failure(accountsRequest("t", "/b"));
    selectAdminTarget(v0);
    expect(await read).toMatchObject({ status: 0 });
  });

  test("超时到期：GET 已知，写请求结果未知；写请求用 30 秒超时", async () => {
    const clock = controllableTimeout();
    hangingFetch();
    const read = failure(accountsRequest("t", "/a"));
    const write = failure(accountsRequest("t", "", { a: 1 }));
    clock.expire();
    expect(await read).toMatchObject({ uncertain: false });
    expect(await write).toMatchObject({ uncertain: true });
    expectOnly30s(clock.timeout);
  });

  test("前置检查：以当前目标判断，非 v1 不发请求；先使读取快照失效（写）", async () => {
    selectAdminTarget(v0);
    const fetcher = stubFetch(json({}));
    expect(await failure(accountsRequest("t", "/a"))).toMatchObject({ code: "target_directory_unsupported", status: 403 });
    expect(await generationDelta(() => accountsRequest("t", "", { a: 1 }))).toBe(1);
    expect(await generationDelta(() => accountsRequest("t", "/a"))).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("响应后 epoch 变化：成功与失败都变为 stale_target，且先于 401 事件", async () => {
    stubFetch(() => { invalidateTargetRequests(); return json({ ok: 1 }); });
    expect(await failure(accountsRequest("t", "/a"))).toMatchObject({ code: "stale_target", status: 0 });
    stubFetch(() => { invalidateTargetRequests(); return json({}, 401); });
    expect(await failure(accountsRequest("t", "/a", { a: 1 }))).toMatchObject({ code: "stale_target" });
    expect(events).toHaveLength(0);
  });

  test("读取快照失效：写请求发起前与结束后各一次，网络错误同样", async () => {
    stubFetch(json({}));
    expect(await generationDelta(() => accountsRequest("t", "", { a: 1 }))).toBe(2);
    stubFetch(new TypeError("net"));
    expect(await generationDelta(() => accountsRequest("t", "", { a: 1 }))).toBe(2);
  });
});

describe("AdminClient", () => {
  const client = (base = "/platform-api", token = "tok", unauthorized = () => {}) => new AdminClient(base, token, unauthorized);

  test("请求体序列化失败按网络错误处理（写请求结果未知），不发请求", async () => {
    const fetcher = stubFetch(json({}));
    expect(await failure<ClientApiError>(client().request("/a", circular()))).toMatchObject({ status: 0, uncertain: true, message: uncertainRequestMessage("未收到管理服务响应。", true) });
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("GET：URL、Bearer（不去空白）、no-store、signal 原样传入，无 credentials/redirect/超时", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    stubFetch(json({ items: [] }));
    const controller = new AbortController();
    expect(await client("/platform-api", " tok ").request("/access", undefined, controller.signal)).toEqual({ items: [] });
    const { url, init } = calls[0];
    expect(url).toBe("/platform-api/access");
    expect(defined(init)).toMatchObject({ method: "GET", cache: "no-store", signal: controller.signal });
    expect(keys(init)).toEqual(["cache", "headers", "method", "signal"]);
    expect(init.headers).toEqual({ Authorization: "Bearer  tok " });
    expect(timeout).not.toHaveBeenCalled();
  });

  test("未传 signal 时不带 signal；空 token 不带 Authorization", async () => {
    stubFetch(json({}));
    await client("/platform-api", "").request("/access");
    expect(calls[0].init.signal).toBeUndefined();
    expect(calls[0].init.headers).toEqual({});
  });

  test("请求体：对象为 JSON，Blob 为 octet-stream；默认 POST，可选 PATCH/DELETE；幂等键可选", async () => {
    stubFetch(json({}));
    const blob = new Blob(["x"]);
    await client().request("/a", { a: 1 });
    await client().request("/b", blob);
    await client().request("/c", { a: 1 }, undefined, { method: "PATCH", idempotency: "key-1" });
    await client().request("/d", undefined, undefined, { method: "DELETE" });
    expect(calls.map(call => call.init.method)).toEqual(["POST", "POST", "PATCH", "DELETE"]);
    expect(calls[0].init.headers).toEqual({ Authorization: "Bearer tok", "Content-Type": "application/json" });
    expect(calls[0].init.body).toBe('{"a":1}');
    expect(calls[1].init.headers).toEqual({ Authorization: "Bearer tok", "Content-Type": "application/octet-stream" });
    expect(calls[1].init.body).toBe(blob);
    expect(calls[2].init.headers).toEqual({ Authorization: "Bearer tok", "Idempotency-Key": "key-1", "Content-Type": "application/json" });
    expect(calls[3].init.body).toBeUndefined();
    expect(calls[3].init.headers).toEqual({ Authorization: "Bearer tok" });
  });

  test("成功响应（platform-api）原样返回，不解包信封", async () => {
    stubFetch(json({ code: "ok", data: { a: 1 } }));
    expect(await client().request("/app")).toEqual({ code: "ok", data: { a: 1 } });
  });

  test("/control-api 信封：code 为 ok 或 0 时解包，其他 code 抛出已知失败；缺 data 键不解包", async () => {
    stubFetch(json({ code: "ok", data: { a: 1 } }), json({ code: 0, data: [1] }), json({ code: "denied", message: "拒绝", data: null }, 200), json({ code: "ok" }));
    expect(await client("/control-api").request("/a")).toEqual({ a: 1 });
    expect(await client("/control-api").request("/b")).toEqual([1]);
    const error = await failure<ClientApiError>(client("/control-api").request("/c", {}));
    expect(error).toBeInstanceOf(ClientApiError);
    expect(error).toMatchObject({ message: "拒绝", status: 200, uncertain: false });
    expect(await client("/control-api").request("/d")).toEqual({ code: "ok" });
  });

  test("/control-api 信封被拒且无 message 时用默认文案", async () => {
    stubFetch(json({ code: "denied", data: null }));
    expect(await failure(client("/control-api").request("/c"))).toMatchObject({ message: "管理请求被拒绝。" });
  });

  test("HTTP 错误：取 error.message，其次 message，其次默认文案", async () => {
    stubFetch(json({ error: { message: "A" }, message: "B" }, 400), json({ message: "B" }, 400), json({}, 418));
    expect((await failure(client().request("/a"))).message).toBe("A");
    expect((await failure(client().request("/b"))).message).toBe("B");
    expect((await failure(client().request("/c"))).message).toBe("请求失败（418）");
  });

  test("uncertain：仅写请求且 status>=500；408、409、429 不算；GET 恒为 false", async () => {
    for (const [status, expected] of [[500, true], [502, true], [408, false], [409, false], [429, false], [400, false]] as const) {
      stubFetch(json({ error: { message: "m" } }, status));
      expect((await failure<ClientApiError>(client().request("/w", { a: 1 }))).uncertain).toBe(expected);
      expect((await failure<ClientApiError>(client().request("/r"))).uncertain).toBe(false);
    }
  });

  test("DELETE（无 body）也是写请求", async () => {
    stubFetch(json({ error: { message: "m" } }, 500));
    expect((await failure<ClientApiError>(client().request("/x", undefined, undefined, { method: "DELETE" }))).uncertain).toBe(true);
  });

  test("503 且为「尚未迁移」固定文案时视为已知拒绝，其他 503 结果未知", async () => {
    const message = "此管理接口尚未迁移，请继续使用原管理服务。";
    stubFetch(json({ error: { message } }, 503), json({ error: { message: "其他" } }, 503), json({ message }, 503));
    expect((await failure<ClientApiError>(client().request("/a", {}))).uncertain).toBe(false);
    expect((await failure<ClientApiError>(client().request("/b", {}))).uncertain).toBe(true);
    expect((await failure<ClientApiError>(client().request("/c", {}))).uncertain).toBe(true);
  });

  test("401：先调用 unauthorized 回调再抛错；invalidateOnUnauthorized:false 不调用", async () => {
    const unauthorized = vi.fn();
    stubFetch(json({ error: { message: "过期" } }, 401));
    expect(await failure(client("/platform-api", "t", unauthorized).request("/a"))).toMatchObject({ status: 401, message: "过期" });
    expect(unauthorized).toHaveBeenCalledTimes(1);
    await failure(client("/platform-api", "t", unauthorized).request("/a", undefined, undefined, { invalidateOnUnauthorized: false }));
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  test("401 且响应体不是 JSON：仍调用回调，再抛无法识别响应", async () => {
    const unauthorized = vi.fn();
    stubFetch(text("nope", 401));
    expect(await failure(client("/platform-api", "t", unauthorized).request("/a"))).toMatchObject({ status: 401, message: "管理服务返回了无法识别的响应。" });
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  test("网络错误：GET 与写请求文案不同，写请求结果未知，状态码为 0", async () => {
    stubFetch(new TypeError("fetch failed"));
    expect(await failure<ClientApiError>(client().request("/a"))).toMatchObject({ message: "无法连接管理服务，请检查服务状态。", status: 0, uncertain: false });
    expect(await failure<ClientApiError>(client().request("/a", { a: 1 }))).toMatchObject({ message: uncertainRequestMessage("未收到管理服务响应。", true), status: 0, uncertain: true });
  });

  test("已中止的 GET 原样重抛底层错误；已中止的写请求仍是结果未知", async () => {
    hangingFetch();
    const read = new AbortController();
    const pendingRead = failure<unknown>(client().request("/a", undefined, read.signal));
    read.abort();
    expect(await pendingRead).toBe(read.signal.reason);
    const write = new AbortController();
    const pendingWrite = failure<ClientApiError>(client().request("/a", { a: 1 }, write.signal));
    write.abort();
    expect(await pendingWrite).toMatchObject({ status: 0, uncertain: true });
  });

  test("没有内置超时：不调用 AbortSignal.timeout，挂起请求保持挂起", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    hangingFetch();
    let settled = false;
    client().request("/a").then(() => { settled = true; }, () => { settled = true; });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(timeout).not.toHaveBeenCalled();
  });

  test("redirect 错误等同网络错误（未设置 redirect 选项，由浏览器默认处理）", async () => {
    stubFetch(new TypeError("redirect"));
    await failure(client().request("/a", { a: 1 }));
    expect(calls[0].init).not.toHaveProperty("redirect");
    expect(calls[0].init).not.toHaveProperty("credentials");
  });

  test("非 JSON 响应：成功与失败同一文案，状态码保留，写请求结果未知", async () => {
    stubFetch(text("<html>", 200), text("<html>", 502));
    expect(await failure<ClientApiError>(client().request("/a"))).toMatchObject({ message: "管理服务返回了无法识别的响应。", status: 200, uncertain: false });
    expect(await failure<ClientApiError>(client().request("/a", { a: 1 }))).toMatchObject({ status: 502, uncertain: true });
  });

  test("format：blob/audio 返回 Blob，html 返回文本，仅在 2xx；失败仍按 JSON 解析", async () => {
    stubFetch(new Response("bin", { status: 200 }), new Response("bin", { status: 200 }), new Response("<p>x</p>", { status: 200 }), json({ error: { message: "m" } }, 404));
    expect(await client().request<Blob>("/a", undefined, undefined, { format: "blob" })).toBeInstanceOf(Blob);
    expect(await client().request<Blob>("/b", undefined, undefined, { format: "audio" })).toBeInstanceOf(Blob);
    expect(await client().request<string>("/c", undefined, undefined, { format: "html" })).toBe("<p>x</p>");
    expect(await failure(client().request("/d", undefined, undefined, { format: "blob" }))).toMatchObject({ message: "m", status: 404 });
  });

  test("401 带 format 时仍先调用回调，再按 JSON 解析错误", async () => {
    const unauthorized = vi.fn();
    stubFetch(json({ error: { message: "x" } }, 401));
    await failure(client("/platform-api", "t", unauthorized).request("/a", undefined, undefined, { format: "html" }));
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  test("不触发目标 epoch 检查，也不派发 business-admin-unauthorized 事件", async () => {
    stubFetch(() => { invalidateTargetRequests(); return json({ ok: 1 }); }, json({}, 401));
    expect(await client().request("/a", { a: 1 })).toEqual({ ok: 1 });
    await failure(client().request("/a"));
    expect(events).toHaveLength(0);
  });

  test("读取快照失效：写请求发起前与响应后各一次（网络错误同样），GET 不失效", async () => {
    stubFetch(json({}));
    expect(await generationDelta(() => client().request("/a", { a: 1 }))).toBe(2);
    expect(await generationDelta(() => client().request("/a"))).toBe(0);
    stubFetch(new TypeError("net"));
    expect(await generationDelta(() => client().request("/a", { a: 1 }))).toBe(2);
    expect(await generationDelta(() => client().request("/a", undefined, undefined, { method: "DELETE" }))).toBe(2);
  });

  test("readList：成功缓存快照，写请求使其失效；中止不写入、失败清除", async () => {
    stubFetch(json({ items: [1] }));
    const instance = client();
    const controller = new AbortController();
    expect(await instance.readList("/list", controller.signal)).toEqual({ items: [1] });
    expect(instance.listSnapshot("/list")).toEqual({ items: [1] });
    invalidateReadSnapshots();
    expect(instance.listSnapshot("/list")).toBeUndefined();
    await instance.readList("/list", controller.signal);
    stubFetch(json({ error: { message: "m" } }, 500));
    await failure(instance.readList("/list", controller.signal));
    expect(instance.listSnapshot("/list")).toBeUndefined();
  });

  test("getActiveTarget 不影响 AdminClient 的请求（URL 只来自构造参数）", async () => {
    selectAdminTarget(v0);
    stubFetch(json({}));
    await client("/control-api").request("/a");
    expect(calls[0].url).toBe("/control-api/a");
    expect(getActiveTarget().id).toBe(v0.id);
  });
});
