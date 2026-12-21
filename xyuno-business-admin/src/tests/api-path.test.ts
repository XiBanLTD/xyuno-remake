import { describe, expect, it } from "vitest";
import { apiPath } from "@/live/infra/api";

describe("apiPath", () => {
  it("omits the question mark when there is no query", () => {
    expect(apiPath("product/model-usage/summary")).toBe("product/model-usage/summary");
    expect(apiPath("product/model-usage/summary", new URLSearchParams())).toBe("product/model-usage/summary");
    expect(apiPath("product/dashboard", "")).toBe("product/dashboard");
    expect(apiPath("product/security-audit/monitor", { provider_days: undefined })).toBe("product/security-audit/monitor");
    expect(apiPath("", new URLSearchParams())).toBe("");
  });

  it("keeps URLSearchParams and serialized queries byte-for-byte", () => {
    const params = new URLSearchParams({ cursor: "", limit: "30", q: "a b&c" });
    expect(apiPath("product/workflows", params)).toBe("product/workflows?" + params);
    expect(apiPath("product/dashboard", params.toString())).toBe("product/dashboard?" + params);
    expect(apiPath("", params)).toBe("?" + params);
  });

  it("serializes records in insertion order and skips only nullish values", () => {
    expect(apiPath("product/prompts/records", { kind: "export", page: 2, page_size: 20 }))
      .toBe("product/prompts/records?kind=export&page=2&page_size=20");
    expect(apiPath("product/accounts/a1", { before: "", tenant_id: null, flag: false }))
      .toBe("product/accounts/a1?before=&flag=false");
  });

  it("matches the previous hand-built queries for the migrated call sites", () => {
    const range = { from: "2026-11-24", to: "2026-12-20" };
    expect(apiPath("product/work-orders/workbench/trend", range))
      .toBe(`product/work-orders/workbench/trend?from=${range.from}&to=${range.to}`);
    expect(apiPath("/service-connections/clients", { page: 3, page_size: 100 }))
      .toBe("/service-connections/clients?page=3&page_size=100");
    expect(apiPath("product/security-audit/monitor", { provider_days: "30" }))
      .toBe("product/security-audit/monitor?provider_days=30");
    const id = "acct_9f1c-2", tenant = "dealer_ab.c1", day = "2026-12-01";
    expect(apiPath("product/accounts/" + encodeURIComponent(id), { tenant_id: tenant }))
      .toBe("product/accounts/" + encodeURIComponent(id) + "?tenant_id=" + encodeURIComponent(tenant));
    expect(apiPath("product/accounts/" + encodeURIComponent(id), { before: day }))
      .toBe("product/accounts/" + encodeURIComponent(id) + "?before=" + encodeURIComponent(day));
  });

  it("decodes to the same values where URLSearchParams and encodeURIComponent bytes differ", () => {
    const value = "a b!'()~*";
    const built = new URL(apiPath("product/accounts/x", { tenant_id: value }), "http://localhost");
    const previous = new URL("product/accounts/x?tenant_id=" + encodeURIComponent(value), "http://localhost");
    expect(built.searchParams.get("tenant_id")).toBe(value);
    expect(built.searchParams.get("tenant_id")).toBe(previous.searchParams.get("tenant_id"));
  });
});
