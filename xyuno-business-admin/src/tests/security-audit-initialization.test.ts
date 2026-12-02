// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof import("react")>(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => boolean) => snapshot(),
}));
beforeEach(() => { sessionStorage.clear(); window.history.replaceState(null, "", "/card-audits"); });
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
const current = async () => (await import("@/live/security-audit-data")).useAuditDemo();

test("显式本地 fixture 配置使普通路径新标签页及刷新默认读取样例", async () => {
  vi.stubEnv("VITE_LOCAL_AUDIT_FIXTURES", "1");
  expect(await current()).toBe(true);
  expect(sessionStorage.getItem("xyuno:audit-demo")).toBeNull();
  vi.resetModules();
  expect(await current()).toBe(true);
});

test.each([undefined, "0"])("未启用本地 fixture 时默认真实数据：%s", async flag => {
  vi.stubEnv("VITE_LOCAL_AUDIT_FIXTURES", flag);
  expect(await current()).toBe(false);
});

test.each(["0", "1"])("URL audit_demo=%s 优先于本地配置和会话，刷新后保留选择", async value => {
  vi.stubEnv("VITE_LOCAL_AUDIT_FIXTURES", value === "1" ? "0" : "1");
  sessionStorage.setItem("xyuno:audit-demo", value === "1" ? "0" : "1");
  window.history.replaceState(null, "", "/card-audits?audit_demo=" + value);
  expect(await current()).toBe(value === "1");
  window.history.replaceState(null, "", "/card-audits");
  vi.resetModules();
  expect(await current()).toBe(value === "1");
});

test("本地 fixture 启用后仍可明确退出且刷新不会重新启用", async () => {
  vi.stubEnv("VITE_LOCAL_AUDIT_FIXTURES", "1");
  const { setAuditDemo, useAuditDemo } = await import("@/live/security-audit-data");
  setAuditDemo(false);
  expect(useAuditDemo()).toBe(false);
  vi.resetModules();
  expect(await current()).toBe(false);
});
