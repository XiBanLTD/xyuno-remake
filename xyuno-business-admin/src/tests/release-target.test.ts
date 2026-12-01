// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { readReleaseTarget } from "@/live/infra/release-target";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); sessionStorage.clear(); });

test("开发环境不设置发行参数时保留双目标", async () => {
  expect(readReleaseTarget({})).toBeUndefined();
  const { adminTargets, getActiveTarget } = await import("@/live/infra/target");
  expect(adminTargets.map(target => target.version)).toEqual(["v0", "v1"]);
  expect(getActiveTarget().version).toBe("v1");
});

test.each([
  { VITE_RELEASE_VERSION: "v0" },
  { VITE_RELEASE_TARGET_ID: "v0-local-docker" },
  { VITE_RELEASE_VERSION: "v2", VITE_RELEASE_TARGET_ID: "v2-local" },
  { VITE_RELEASE_VERSION: "v0", VITE_RELEASE_TARGET_ID: "v1-local" },
  { VITE_RELEASE_VERSION: "", VITE_RELEASE_TARGET_ID: "" },
  { VITE_RELEASE_VERSION: "v0", VITE_RELEASE_TARGET_ID: "v0-unsafe;host" },
  { VITE_RELEASE_VERSION: "v0", VITE_RELEASE_TARGET_ID: "v0-demo", VITE_BUSINESS_DEMO: "1" },
  { VITE_RELEASE_VERSION: "v1", VITE_RELEASE_TARGET_ID: "v1-local", VITE_ADMIN_AUTH_MODE: "legacy" },
])("拒绝缺少、无效或跨版本发行配置 %j", config => {
  expect(() => readReleaseTarget(config)).toThrow();
});

test.each(["v0", "v1"] as const)("%s发行仅注册本套目标，旧偏好和外部目标不能绕过", async version => {
  vi.stubEnv("VITE_RELEASE_VERSION", version);
  vi.stubEnv("VITE_RELEASE_TARGET_ID", `${version}-local-docker`);
  sessionStorage.setItem("xyuno:business:target", version === "v0" ? "local-remake-v1" : "local-xyuno-v0");
  const { adminTargets, getActiveTarget, selectAdminTarget } = await import("@/live/infra/target");
  expect(adminTargets).toHaveLength(1);
  expect(getActiveTarget()).toMatchObject({ id: `${version}-local-docker`, version, configured: true });
  expect(() => selectAdminTarget({ ...getActiveTarget(), version: version === "v0" ? "v1" : "v0" })).toThrow();
  expect(getActiveTarget()).toBe(adminTargets[0]);
});
