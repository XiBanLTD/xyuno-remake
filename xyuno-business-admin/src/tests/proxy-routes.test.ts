import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { controlPlaneProxyKey, v1BackendPath, v1BusinessProxyKey } from "@/live/infra/proxy-routes";
// The dev servers forward only whitelisted service-connection paths to Service Admin; anything else falls through
// to the page and the browser receives HTML. Every endpoint the communication pages call must be listed.
const business = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
const service = readFileSync(new URL("../../../xyuno-service-admin/vite.config.ts", import.meta.url), "utf8");
const legacyRoutes = new RegExp(controlPlaneProxyKey("/api")), v1Routes = new RegExp(controlPlaneProxyKey("/api/v1"));
const serviceRoutes = new RegExp("^(?:" + /const connectionRoutes='([^']+)'/.exec(service)![1]!.replaceAll("\\\\", "\\") + ")(?:\\?.*)?$");
const calls = ["capabilities", "diagnostics", "certificates", "clients", "clients/requests/lookup", "clients/abc/tests", "clients/abc/activations", "clients/abc/diagnostics",
  "authorization", "authorization/business-to-client", "authorization/client-to-business", "catalog"];
test("the business admin proxy forwards every communication endpoint, including API authorization", () => {
  for (const routes of [legacyRoutes, v1Routes]) {
    const prefix = routes === v1Routes ? "/api/v1" : "/api";
    for (const call of calls) expect(routes.test(prefix + "/service-connections/" + call), prefix + " " + call).toBe(true);
    expect(routes.test(prefix + "/service-connections/authorization/sideways")).toBe(false);
  }
  for (const key of ["controlPlaneProxyKey('/api/v1')", "v1BusinessProxyKey", "controlPlaneProxyKey('/api')"]) expect(business).toContain(`[${key}]`);
});
test("v1 browser paths map to the unchanged backend paths", () => {
  const business = new RegExp(v1BusinessProxyKey);
  for (const path of ["/api/v1/product/overview", "/api/v1/product/accounts?limit=30", "/api/v1/capabilities", "/api/v1/tasks?offset=0", "/api/v1/actions/a1", "/api/v1/product/tickets/events/ws"])
    expect(business.test(path), path).toBe(true);
  for (const path of ["/api/v1/admin-auth/me", "/api/v1/productx", "/api/v1/providers", "/admin/v1/product/overview", "/api/v10/product"])
    expect(business.test(path), path).toBe(false);
  expect(v1BackendPath("/api/v1/product/accounts/a%2Fb?q=a+b&tenant_id=t1")).toBe("/admin/v1/product/accounts/a%2Fb?q=a+b&tenant_id=t1");
  expect(v1BackendPath("/api/v1/capabilities")).toBe("/admin/v1/capabilities");
  expect(v1BackendPath("/api/v1/tasks?offset=0")).toBe("/admin/v1/tasks?offset=0");
  expect(v1BackendPath("/api/v1/product/tickets/events/ws")).toBe("/admin/v1/product/tickets/events/ws");
  expect(v1BackendPath("/api/v1/admin-auth/login/password")).toBe("/api/admin-auth/login/password");
  expect(v1BackendPath("/api/v1/admin-users/ops?limit=30")).toBe("/api/admin-users/ops?limit=30");
  expect(v1BackendPath("/api/v1/service-connections/clients?page=1&page_size=100")).toBe("/api/service-connections/clients?page=1&page_size=100");
  expect(v1BackendPath("/admin/v1/product/overview")).toBe("/admin/v1/product/overview");
  for (const path of ["/api/v1/admin-auth/me", "/api/v1/admin-users/ops", "/api/v1/service-connections/catalog"]) {
    expect(v1Routes.test(path), path).toBe(true);
    expect(legacyRoutes.test(v1BackendPath(path)), path).toBe(true);
  }
  expect(legacyRoutes.test("/api/v1/admin-auth/me")).toBe(false);
});
test("the service admin proxy forwards every communication endpoint, including API authorization", () => {
  for (const call of calls) expect(serviceRoutes.test("service-connections/" + call), call).toBe(true);
  expect(serviceRoutes.test("service-connections/authorization/sideways")).toBe(false);
});
