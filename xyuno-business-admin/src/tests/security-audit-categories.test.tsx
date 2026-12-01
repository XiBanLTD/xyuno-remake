// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditDashboardPage } from "@/live/security-audit";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "audit-category-test", target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AreaChart: ({ data, children }: { data: unknown[]; children: React.ReactNode }) => <svg data-testid="sparkline" data-points={JSON.stringify(data)}>{children}</svg>,
  Area: ({ isAnimationActive, dataKey }: { isAnimationActive: boolean; dataKey: string }) => <g data-series={dataKey} data-animate={String(isAnimationActive)} />,
  CartesianGrid: () => null, XAxis: () => null, Tooltip: () => null,
}));
const dimensions = [{ id: "contentModeration", name: "内容合规", total: 4, risk_count: 1 }, { id: "sensitiveData", name: "敏感内容", total: 2, risk_count: 1 }];
const all = { selected_dimension: "all", total: 10, risk_count: 3, linked_count: 4, unlinked_count: 6, dimensions, top_labels: [{ label: "全部标签", count: 3 }], trend: [{ date: "2026-12-01", total: 10, risk_count: 3, observed: true, complete: false }], health: { credential_configured: false }, state: { enabled: false } };
const content = { ...all, selected_dimension: "contentModeration", total: 4, risk_count: 1, top_labels: [{ label: "合规标签", count: 1 }], trend: [{ date: "2026-12-01", total: 4, risk_count: 1, observed: true, complete: false }] };
const sensitive = { ...all, selected_dimension: "sensitiveData", total: 2, risk_count: 1, top_labels: [{ label: "敏感标签", count: 1 }], trend: [{ date: "2026-12-01", total: 2, risk_count: 1, observed: true, complete: false }] };
let host: HTMLDivElement, root: Root, calls: string[];
let respond: (dimension: string) => Promise<Response>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  calls = [];
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  respond = async dimension => Response.json(dimension === "contentModeration" ? content : dimension === "sensitiveData" ? sensitive : all);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const dimension = new URL(url, "http://localhost").searchParams.get("dimension")!;
    calls.push(dimension); return respond(dimension);
  }));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = () => act(async () => { root.render(<AuditDashboardPage />); });
const select = () => host.querySelector('[role="combobox"][aria-label="检测分类"]')!;
const metric = (name: string) => host.querySelector(`[aria-label="${name}"] strong`)?.textContent;
const dimensionButton = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="查看${name}检测结果"]`)!;
const clickDimension = (name: string) => act(async () => dimensionButton(name).click());

test("维度按钮发真实参数，Select与选中态同步，数字/趋势/TOP5联动并可返回全部", async () => {
  await render();
  expect(calls).toEqual(["all"]); expect(metric("已同步检测记录")).toBe("10");
  await clickDimension("内容合规");
  expect(calls.at(-1)).toBe("contentModeration");
  expect(select().textContent).toBe("内容合规");
  expect(dimensionButton("内容合规").getAttribute("aria-pressed")).toBe("true");
  expect(metric("已同步检测记录")).toBe("4"); expect(metric("检出风险")).toBe("1");
  expect(host.querySelector('[aria-label="风险标签 TOP 5"]')?.textContent).toContain("合规标签");
  expect(host.textContent).not.toContain("全部标签");
  expect(JSON.parse(host.querySelector('[data-testid="sparkline"]')!.getAttribute("data-points")!)[0].total).toBe(4);
  await chooseSelect(select(), "sensitiveData");
  expect(calls.at(-1)).toBe("sensitiveData");
  expect(dimensionButton("敏感内容").getAttribute("aria-pressed")).toBe("true");
  expect(dimensionButton("内容合规").getAttribute("aria-pressed")).toBe("false");
  expect(metric("已同步检测记录")).toBe("2"); expect(host.textContent).toContain("敏感标签");
  await chooseSelect(select(), "all");
  expect(calls.at(-1)).toBe("all"); expect(metric("已同步检测记录")).toBe("10");
  expect(host.textContent).toContain("全部标签");
});
test("切换分类立即清旧数据，延迟读取期间不把全量数字或标签冒充新维度", async () => {
  let release!: (value: Response) => void;
  await render();
  respond = async dimension => dimension === "contentModeration" ? new Promise(resolve => { release = resolve; }) : Response.json(all);
  await clickDimension("内容合规");
  expect(host.querySelector(".audit-overview")?.getAttribute("aria-busy")).toBe("true");
  expect(metric("已同步检测记录")).toBe("—");
  expect(host.textContent).not.toContain("全部标签");
  await act(async () => release(Response.json(content)));
  expect(metric("已同步检测记录")).toBe("4");
  expect(host.querySelector(".audit-overview")?.getAttribute("aria-busy")).toBe("false");
});
test("分维查询失败显示错误且不伪造成功零值，改回全部可恢复", async () => {
  await render();
  respond = async dimension => dimension === "contentModeration" ? Response.json({ error: { code: "forbidden", message: "没有当前维度查看权限" } }, { status: 403 }) : Response.json(all);
  await clickDimension("内容合规");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("没有当前维度查看权限");
  expect(metric("已同步检测记录")).toBe("—");
  await chooseSelect(select(), "all");
  expect(metric("已同步检测记录")).toBe("10");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
test("无凭据仍有关系动效，未接入卡片链路静止；暂停与重开不影响后台同步", async () => {
  await render();
  expect(host.querySelector(".audit-overview")?.getAttribute("data-motion")).toBe("on");
  expect(host.querySelectorAll(".audit-flow-pulse")).toHaveLength(9);
  expect(host.querySelector(".audit-flow-scenario-unavailable .audit-flow-pulse")).toBeNull();
  expect(host.textContent).toContain("待接入");
  expect(host.querySelector('.audit-source-node-0')?.textContent).toContain("未接入");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="暂停动效"]')!.click());
  expect(host.querySelector(".audit-overview")?.getAttribute("data-motion")).toBe("off");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="开启动效"]')!.click());
  expect(host.querySelector(".audit-overview")?.getAttribute("data-motion")).toBe("on");
  expect(calls).toEqual(["all"]);
});
test("系统减少动态时默认静止且图表过渡关闭，分类仍可键盘聚焦选择", async () => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  await render();
  expect(host.querySelector(".audit-overview")?.getAttribute("data-motion")).toBe("off");
  expect(host.querySelector<HTMLButtonElement>('[aria-label="系统已减少动态效果"]')?.disabled).toBe(true);
  expect(host.querySelector('[data-series="total"]')?.getAttribute("data-animate")).toBe("false");
  const button = dimensionButton("内容合规");
  expect(button.type).toBe("button");
  button.focus(); expect(document.activeElement).toBe(button);
  await clickDimension("内容合规");
  expect(metric("已同步检测记录")).toBe("4");
});
