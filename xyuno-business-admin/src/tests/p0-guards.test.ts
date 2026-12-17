import { expect, test } from "vitest";
import { priceForm } from "@/live/domains/billing/price-form";
import { supportModules } from "@/app/support-access";

test("受管模型改价需要确认，并说明已分发引用将失效", () => {
  const spec = priceForm({ model: "m1", revision: 3, mode: "tokens", enabled: true }, [], "price:m1:3");
  expect(spec.confirm).toBe(true);
  expect(spec.description).toContain("price:m1:3");
  expect(spec.description).toContain("price:m1:4");
});

test("未受管模型改价沿用原说明且不要求确认", () => {
  const spec = priceForm({ model: "m1", revision: 3 }, []);
  expect(spec.confirm).toBe(false);
  expect(spec.description).toBe("新调用使用启用的售价，历史账单保留当时的价格。");
});

test("客服受限菜单与路由守卫一致，不出现无法进入的审核工单", () => {
  expect(supportModules({ role: "admin", access: "review_tickets" })).toEqual(["reviews", "tickets"]);
  expect(supportModules({ role: "reviewer", access: "review_tickets", permissions: ["product.security-risk.review"] }))
    .toEqual(["reviews", "tickets", "content-audits", "user-safety"]);
});
