import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
// The dev servers forward only whitelisted service-connection paths to Service Admin; anything else falls through
// to the page and the browser receives HTML. Every endpoint the communication pages call must be listed.
const business = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
const service = readFileSync(new URL("../../../xyuno-service-admin/vite.config.ts", import.meta.url), "utf8");
const businessRoutes = new RegExp(/"(\^\/api\/[^"]+)":/.exec(business)![1]!.replaceAll("\\\\", "\\"));
const serviceRoutes = new RegExp("^(?:" + /const connectionRoutes='([^']+)'/.exec(service)![1]!.replaceAll("\\\\", "\\") + ")(?:\\?.*)?$");
const calls = ["capabilities", "diagnostics", "certificates", "clients", "clients/requests/lookup", "clients/abc/tests", "clients/abc/activations", "clients/abc/diagnostics",
  "authorization", "authorization/business-to-client", "authorization/client-to-business", "catalog"];
test("the business admin proxy forwards every communication endpoint, including API authorization", () => {
  for (const call of calls) expect(businessRoutes.test("/api/service-connections/" + call), call).toBe(true);
  expect(businessRoutes.test("/api/service-connections/authorization/sideways")).toBe(false);
});
test("the service admin proxy forwards every communication endpoint, including API authorization", () => {
  for (const call of calls) expect(serviceRoutes.test("service-connections/" + call), call).toBe(true);
  expect(serviceRoutes.test("service-connections/authorization/sideways")).toBe(false);
});
