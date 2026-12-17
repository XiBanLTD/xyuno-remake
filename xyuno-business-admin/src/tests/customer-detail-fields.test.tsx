// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CustomerAccountDetails } from "@/live/domains/accounts/customer-account";
vi.mock("@/live/infra/query", async () => {
  const { useState } = await import('react');
  return { useQuery: () => {
    const [query,setQuery] = useState<Record<string,string>>({});
    return [query,(patch: Record<string,string | undefined>) => setQuery(previous => {
      const next = {...previous};
      for (const [key,value] of Object.entries(patch)) { if (value === undefined) delete next[key]; else next[key] = value; }
      return next;
    })];
  } };
});
vi.mock("@/live/domains/accounts/customer-history", () => ({ CustomerHistory: () => <div>关联历史</div> }));
vi.mock("@/live/domains/accounts/customer-sk", () => ({ CustomerSk: () => <div>SK 操作</div> }));
vi.mock("@/live/domains/accounts/customer-credit", () => ({ CustomerCredit: () => <div>积分操作</div> }));
vi.mock("@/live/domains/accounts/customer-online-trend", () => ({ CustomerOnlineTrend: () => <div>在线趋势</div> }));
vi.mock("@/live/domains/analytics/data-statistics", () => ({ AccountStatistics: () => <div>原用量内容</div> }));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const row = { id: "account_" + "a".repeat(100), tenant_id: "tenant_" + "b".repeat(100), product_status: "suspended", suspension_reason: "第一行\n第二行", email: "   " };
const field = (label: string) => [...host.querySelectorAll("dt")].find(node => node.textContent?.includes(label))!.nextElementSibling!;

test("账号资料复用字段行，保留分组、完整 ID、多行原因和缺失占位", async () => {
  await act(async () => root.render(<CustomerAccountDetails row={row} />));
  for (const heading of ["账号信息", "联系方式与资格", "活跃情况"]) expect(host.textContent).toContain(heading);
  expect(field("账号 ID").querySelector("span > span")?.textContent).toBe(row.id);
  expect(field("所属租户").querySelector("span > span")?.textContent).toBe(row.tenant_id);
  expect(field("账号 ID").className).toContain("[overflow-wrap:anywhere]");
  expect(field("停用原因").textContent).toBe("第一行\n第二行");
  expect(field("停用原因").className).toContain("whitespace-pre-wrap");
  expect(field("登录邮箱").textContent).toBe("—");
  expect(field("手机号").textContent).toBe("—");
  expect([...host.querySelectorAll('button[aria-label^="复制"]')].map(node => node.getAttribute('aria-label'))).toEqual(['复制账号 ID', '复制所属租户']);
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(node => node.textContent === "数据与用量")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
  expect(host.textContent).toContain("原用量内容");
});

test("编辑仅保留原只读字段，legacy 不扩展联系方式或操作", async () => {
  await act(async () => root.render(<CustomerAccountDetails row={row} editing />));
  expect(host.textContent).toContain("只读账号信息");
  expect(host.textContent).not.toContain("显示名");
  expect(host.textContent).not.toContain("SK 操作");
  expect(host.textContent).not.toContain("登录邮箱");
  expect(host.querySelector('[role="tab"]')).toBeNull();
  await act(async () => root.render(<CustomerAccountDetails row={row} legacy />));
  expect(host.textContent).toContain("绑定信息");
  expect(host.textContent).not.toContain("登录邮箱");
  expect(host.textContent).not.toContain("积分操作");
  expect(host.textContent).toContain("未提供");
  expect(host.textContent).toContain("暂无操作记录");
  expect(field("账号 ID").className).not.toContain("whitespace-pre-wrap");
  expect(host.querySelector('button[aria-label^="复制"]')).toBeNull();
});

test("非空上游号提供复制，其他资料字段不增加复制按钮", async () => {
  await act(async () => root.render(<CustomerAccountDetails row={{ ...row, upstream_user_id: "upstream_exact", email: "mail@example.com", phone: "123" }} />));
  expect([...host.querySelectorAll('button[aria-label^="复制"]')].map(node => node.getAttribute('aria-label'))).toEqual(['复制账号 ID', '复制所属租户', '复制上游用户 ID']);
  expect(field("上游用户 ID").textContent).toContain('upstream_exact');
});
