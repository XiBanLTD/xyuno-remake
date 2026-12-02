// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import type { UserConfigFnObject } from "vite";
import config from "../../vite.config";

const flags = vi.hoisted(() => ({ enabled: true }));
vi.mock("node:fs", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs")>(),
  existsSync: () => flags.enabled,
}));
afterEach(() => { vi.unstubAllEnvs(); flags.enabled = true; });
test.each([
  ["serve", "development", false, true, "http://127.0.0.1:18187", undefined, "1"],
  ["serve", "development", false, false, "http://127.0.0.1:18187", undefined, "0"],
  ["build", "production", false, true, "http://127.0.0.1:18187", undefined, "0"],
  ["serve", "development", true, true, "http://127.0.0.1:18187", undefined, "0"],
  ["serve", "production", false, true, "http://127.0.0.1:18187", undefined, "0"],
  ["serve", "development", false, true, "https://business.example", undefined, "0"],
  ["serve", "development", false, true, "http://127.0.0.1:18187", "https://auth.example", "0"],
] as const)("本地审计 fixture 边界 %s %s preview=%s flag=%s API=%s auth=%s", (command, mode, isPreview, enabled, api, auth, expected) => {
  flags.enabled = enabled;
  vi.stubEnv("BUSINESS_ADMIN_API_TARGET", api);
  vi.stubEnv("BUSINESS_ADMIN_AUTH_TARGET", auth);
  const result = (config as UserConfigFnObject)({ command, mode, isPreview });
  expect(result.define?.["import.meta.env.VITE_LOCAL_AUDIT_FIXTURES"]).toBe(JSON.stringify(expected));
});
