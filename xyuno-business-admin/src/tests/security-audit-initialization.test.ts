// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { useAuditDemo } from "@/live/security-audit-data";
afterEach(() => { vi.unstubAllEnvs(); sessionStorage.clear(); });
test("旧本地开关、URL及浏览器偏好均不能启用演示数据", () => {
 vi.stubEnv("VITE_LOCAL_AUDIT_FIXTURES", "1");
 sessionStorage.setItem("xyuno:audit-demo", "1");
 window.history.replaceState(null, "", "/?audit_demo=1");
 expect(useAuditDemo()).toBe(false);
});
