import { describe, expect, it } from "vitest";
import { isLegacyReadPath } from "@/live/compat/v0/legacy-routes";
import { legacyCanAccess, legacyDisplayData, legacyHome, legacyPage, legacyResourcePath, mapLegacyAccount } from "@/live/compat/v0/legacy-product";

describe("old read-only product boundary", () => {
  it("limited review_tickets identities land on an allowed queue without overview admission", () => {
    const profile = { role: "admin", access: "review_tickets" };
    expect(legacyHome(profile)).toBe("reviews");
    for (const module of ["reviews", "tickets"]) expect(legacyCanAccess(profile, module)).toBe(true);
    for (const module of ["overview", "accounts", "registration-invites", "work-orders", "reports", "billing"]) expect(legacyCanAccess(profile, module)).toBe(false);
    expect(legacyCanAccess({ role: "dealer" }, "system-models")).toBe(false);
    expect(legacyCanAccess({ role: "superadmin" }, "system-models")).toBe(true);
    expect(legacyCanAccess({}, "overview")).toBe(false);
  });
  it("allows exact authorized conversation reads and rejects unrelated paths", () => {
    for (const path of ["product/accounts/export", "product/session", "product/registration-invites?cursor=123", "product/accounts/account_1?before=2026-01-01", "product/reviews/review-1", "product/dashboard?view=features", "product/tickets/events/ws", "product/tickets/t1", "product/tickets/t1/assets/a1", "product/tickets/t1/receipt?request_id=key&text_sha256=abc"]) expect(isLegacyReadPath(path)).toBe(true);
    for (const path of ["product/tickets/t1/delete", "product/work-orders", "product/work-orders/ensure-review", "api/admin-users", "admin-users", "product/cdk", "registration-invites", "product/reviews/r1/decision", "product/accounts/a%2Fb", "product/accounts/../billing", "/product/accounts", "product/session#x"]) expect(isLegacyReadPath(path)).toBe(false);
  });
  it("keeps opaque cursor and old query names instead of introducing arbitrary page jumps", () => {
    const path = legacyResourcePath("accounts", { q: "名字+空格", status: "active", missing: "true", page: "9", account_type: "admin" }, "opaque/+==");
    const params = new URL("https://local/" + path).searchParams;
    expect(params.get("cursor")).toBe("opaque/+==");
    expect(params.get("q")).toBe("名字+空格");
    expect(params.get("missing")).toBe("true");
    expect(params.has("page")).toBe(false);
    expect(params.has("account_type")).toBe(false);
    expect(legacyPage({ items: [{ id: "a" }], next_cursor: "opaque/+==" })).toEqual({ items: [{ id: "a" }], nextCursor: "opaque/+==" });
    expect(legacyPage({ items: [], next_cursor: null, total: 0 }).total).toBe(0);
    expect(() => legacyPage({ next_cursor: null })).toThrow("items");
    expect(() => legacyPage({ items: [], next_cursor: {} })).toThrow("分页");
  });
  it("maps old accounts explicitly without inventing new account metadata or online time", () => {
    expect(mapLegacyAccount({ id: "old_1", display: { name: "旧昵称" }, product_status: "suspended", online_ms: 119999, xiaohongshu_id: "xhs_7", tenant_id: "tenant_1" })).toMatchObject({ id: "old_1", name: "旧昵称", status: "suspended", onlineMinutes: "1", xiaohongshuId: "xhs_7", tenantId: "tenant_1" });
    expect(mapLegacyAccount({ id: "old_2" }).onlineMinutes).toBe("");
    expect(mapLegacyAccount({ online_ms: "invalid" }).onlineMinutes).toBe("");
    expect(legacyResourcePath("accounts", {}, "", "old_1", "2026-01-01")).toContain("before=2026-01-01");
  });
  it("preserves product invitation route, billing scope, six dashboard views and exact old amounts", () => {
    expect(legacyResourcePath("registration-invites", {})).toBe("product/registration-invites?limit=10");
    expect(() => legacyResourcePath("billing", {})).toThrow("账号 ID");
    expect(legacyResourcePath("billing", { account_id: "old_1" })).toBe("product/billing?limit=10&account_id=old_1");
    expect(legacyResourcePath("system-models", {})).toBe("product/prices");
    for (const view of ["overview", "realtime", "features", "users", "works", "push"]) expect(legacyResourcePath("dashboard", { view })).toContain("view=" + view);
    expect(legacyDisplayData({ amount: "900719925474099312345", snapshot: { name: "作品", token: "must-not-render", content: { text: "正文" } }, password: "hidden", unknown: "not a documented field" })).toEqual({ "金额（旧单位）": "900719925474099312345", "审核快照": { "名称": "作品", "内容": { "文本": "正文" } } });
    expect(() => legacyResourcePath("cdk", {})).toThrow("不支持");
    expect(legacyResourcePath("tickets", {}, "", "t1")).toBe("product/tickets/t1?limit=10");
  });
});

import { legacyPushPage, legacyPushSourcePage } from '@/live/compat/v0/legacy-product';
it.each([0, 9, 10, 11, 19, 20, 21, 30, 31, 40, 41])('adapts fixed v0 push pages to ten without gaps for %i works', total => {
  const works = Array.from({ length: total }, (_, i) => ({ id: String(i) }));
  const seen: unknown[] = [];
  for (let page = 1; page <= Math.max(1, Math.ceil(total / 10)); page++) {
    const sourcePage = legacyPushSourcePage(page);
    expect(sourcePage).toBe(Math.ceil(page / 2));
    const sourceStart = (sourcePage - 1) * 20;
    const result = legacyPushPage({ works: works.slice(sourceStart, sourceStart + 20), push_page: sourcePage, push_page_size: 20, push_total: total, push_has_more: sourceStart + 20 < total }, page);
    expect(result.push_page).toBe(page);
    expect(result.push_page_size).toBe(10);
    expect(result.push_total).toBe(total);
    expect(result.push_has_more).toBe(page * 10 < total);
    expect((result.works as unknown[]).length).toBe(Math.min(10, Math.max(0, total - (page - 1) * 10)));
    seen.push(...result.works as unknown[]);
  }
  expect(seen).toEqual(works);
});
it('rejects a non-v0 page size instead of accidentally splitting a Node page of ten', () => {
  expect(() => legacyPushPage({ works: [], push_page: 1, push_page_size: 10 }, 1)).toThrow('分页格式');
});
