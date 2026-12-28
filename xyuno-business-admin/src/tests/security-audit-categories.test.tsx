// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuditDashboardPage } from "@/live/security-audit";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: auditToken, target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AreaChart: ({ data, children }: { data: unknown[]; children: React.ReactNode }) => <svg data-testid="sparkline" data-points={JSON.stringify(data)}>{children}</svg>,
  Area: ({ isAnimationActive, dataKey }: { isAnimationActive: boolean; dataKey: string }) => <g data-series={dataKey} data-animate={String(isAnimationActive)} />,
  CartesianGrid: () => null, XAxis: () => null, Tooltip: () => null,
}));
let auditToken = "";
const notifications = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: notifications }));
const dimensions = [{ id: "contentModeration", name: "内容合规", total: 4, risk_count: 1 }, { id: "sensitiveData", name: "敏感内容", total: 2, risk_count: 1 }];
const all = { selected_dimension: "all", stages: [{id:"input",total:7},{id:"output",total:3}], total: 10, risk_count: 3, linked_count: 4, unlinked_count: 6, dimensions, top_labels: [{ label: "全部标签", count: 3 }], trend: [{ date: "2026-12-01", total: 10, risk_count: 3, observed: true, complete: false }], health: { credential_configured: false }, state: { enabled: false } };
const content = { ...all, selected_dimension: "contentModeration", total: 4, risk_count: 1, top_labels: [{ label: "合规标签", count: 1 }], trend: [{ date: "2026-12-01", total: 4, risk_count: 1, observed: true, complete: false }] };
const sensitive = { ...all, selected_dimension: "sensitiveData", total: 2, risk_count: 1, top_labels: [{ label: "敏感标签", count: 1 }], trend: [{ date: "2026-12-01", total: 2, risk_count: 1, observed: true, complete: false }] };
let host: HTMLDivElement, root: Root, calls: string[];
let respond: (dimension: string, scenario: string) => Promise<Response>;
let parameters: { dimension: string; scenario: string }[];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  auditToken = crypto.randomUUID();
  calls = []; parameters = [];
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  respond = async dimension => Response.json(dimension === "contentModeration" ? content : dimension === "sensitiveData" ? sensitive : all);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const endpoint = new URL(url, "http://localhost");
    if (!endpoint.pathname.endsWith("/dashboard")) return Response.json({overview: {}});
    const query = endpoint.searchParams;
    const dimension = query.get("dimension")!, scenario = query.get("scenario")!;
    calls.push(dimension); parameters.push({ dimension, scenario }); return respond(dimension, scenario);
  }));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = () => act(async () => { root.render(<AuditDashboardPage />); });
const select = () => host.querySelector('[role="combobox"][aria-label="检测分类"]')!;
const metric = (name: string) => host.querySelector(`[aria-label="${name}"] strong`)?.textContent;
const clickDimension = (name: string) => chooseSelect(select(), name === "内容合规" ? "contentModeration" : "sensitiveData");

test("维度选择发真实参数，Select与选中态同步，数字/趋势/TOP5联动并可返回全部", async () => {
  await render();
  expect(calls).toEqual(["all"]); expect(metric("已同步检测记录")).toBe("10");
  await clickDimension("内容合规");
  expect(calls.at(-1)).toBe("contentModeration");
  expect(select().textContent).toBe("内容合规");
  expect(select().textContent).toBe("内容合规");
  expect(metric("已同步检测记录")).toBe("4"); expect(metric("检出风险")).toBe("1");
  expect(host.querySelector('[aria-label="风险标签 TOP 5"]')?.textContent).toContain("合规标签");
  expect(host.textContent).not.toContain("全部标签");
  expect(JSON.parse(host.querySelector('[data-testid="sparkline"]')!.getAttribute("data-points")!)[0].total).toBe(4);
  await chooseSelect(select(), "sensitiveData");
  expect(calls.at(-1)).toBe("sensitiveData");
  expect(select().textContent).toBe("敏感内容");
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
  respond = async dimension => dimension === "contentModeration" ? Response.json({ error: { code: "permission_denied", message: "没有当前维度查看权限" } }, { status: 403 }) : Response.json(all);
  await clickDimension("内容合规");
  expect(notifications.error).toHaveBeenCalledWith("没有当前维度查看权限", expect.any(Object));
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
  expect(host.querySelectorAll(".audit-flow-base")).toHaveLength(11);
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
  const button = select() as HTMLButtonElement;
  expect(button.type).toBe("button");
  button.focus(); expect(document.activeElement).toBe(button);
  await clickDimension("内容合规");
  expect(metric("已同步检测记录")).toBe("4");
});

const inputResult = { ...all, selected_scenario: "input", scenario_available: true, total: 7, risk_count: 2, top_labels: [{ label: "输入标签", count: 2 }], trend: [{ date: "2026-12-01", total: 7, risk_count: 2, observed: true, complete: false }] };
const inputContentResult = { ...content, selected_scenario: "input", scenario_available: true, total: 2, top_labels: [{ label: "输入合规标签", count: 1 }], trend: [{ date: "2026-12-01", total: 2, risk_count: 1, observed: true, complete: false }] };
const outputContentResult = { ...content, selected_scenario: "output", scenario_available: true, total: 1, top_labels: [{ label: "输出合规标签", count: 1 }], trend: [{ date: "2026-12-01", total: 1, risk_count: 1, observed: true, complete: false }] };
const cardResult = { ...all, selected_scenario: "card", scenario_available: false, total: 0, risk_count: 0, top_labels: [], trend: [{ date: "2026-12-01", total: null, risk_count: null, observed: false, complete: false }] };
const scenarioButton = (_name?: string) => host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="审核场景"]')!;
const clickScenario = (name: string) => chooseSelect(scenarioButton(), name === "用户输入" ? "input" : name === "模型输出" ? "output" : "card");
const allScenarios = () => chooseSelect(scenarioButton(), "all");
test("审核场景选择与维度组成真实联合查询，更新数字/趋势/TOP5并可单独取消场景", async () => {
  respond = async (dimension, scenario) => Response.json(scenario === "input" ? dimension === "contentModeration" ? inputContentResult : inputResult : scenario === "output" ? outputContentResult : dimension === "contentModeration" ? content : all);
  await render();
  expect(parameters[0]).toEqual({ dimension: "all", scenario: "all" });
  await clickScenario("用户输入");
  expect(parameters.at(-1)).toEqual({ dimension: "all", scenario: "input" });
  expect(scenarioButton().textContent).toBe("用户输入");
  expect(metric("已同步检测记录")).toBe("7"); expect(host.textContent).toContain("输入标签");
  expect(JSON.parse(host.querySelector('[data-testid="sparkline"]')!.getAttribute("data-points")!)[0].total).toBe(7);
  await chooseSelect(select(), "contentModeration");
  expect(parameters.at(-1)).toEqual({ dimension: "contentModeration", scenario: "input" });
  expect(metric("已同步检测记录")).toBe("2"); expect(host.textContent).toContain("输入合规标签");
  await allScenarios();
  expect(parameters.at(-1)).toEqual({ dimension: "contentModeration", scenario: "all" });
  expect(metric("已同步检测记录")).toBe("4");
  expect(host.querySelector('.audit-scenario-footer button')).toBeNull();
  expect(scenarioButton().textContent).toBe("全部场景");
  await clickScenario("模型输出");
  expect(parameters.at(-1)).toEqual({ dimension: "contentModeration", scenario: "output" });
  expect(metric("已同步检测记录")).toBe("1"); expect(host.textContent).toContain("输出合规标签");
});
test("卡片内容可选中但呈未接入空态，不拿卡片上下文或零记录冒充已完成检测", async () => {
  respond = async (_dimension, scenario) => Response.json(scenario === "card" ? cardResult : all);
  await render();
  const card = scenarioButton("卡片发布审核");
  expect(card.type).toBe("button"); card.focus(); expect(document.activeElement).toBe(card);
  await clickScenario("卡片发布审核");
  expect(parameters.at(-1)).toEqual({ dimension: "all", scenario: "card" });
  expect(scenarioButton().textContent).toBe("卡片发布审核");
  expect(metric("发布审核申请")).toBe("—"); expect(metric("检出风险")).toBe("—");
  expect(host.querySelector('[aria-label="风险标签 TOP 5"]')?.textContent).toContain("发布审核记录没有云端风险标签");
  expect(host.querySelector('[data-testid="sparkline"]')).toBeNull();
  await allScenarios(); expect(metric("已同步检测记录")).toBe("10");
});
test("切场景清旧结果，输出场景错误不会显示成功空结果；取消后恢复全量", async () => {
  let release!: (value: Response) => void;
  await render();
  respond = async (_dimension, scenario) => scenario === "input" ? new Promise(resolve => { release = resolve; }) : scenario === "output" ? Response.json({ error: { code: "forbidden", message: "没有输出场景权限" } }, { status: 403 }) : Response.json(all);
  await clickScenario("用户输入");
  expect(host.querySelector(".audit-overview")?.getAttribute("aria-busy")).toBe("true");
  expect(metric("已同步检测记录")).toBe("—"); expect(host.textContent).not.toContain("全部标签");
  await act(async () => release(Response.json(inputResult)));
  expect(metric("已同步检测记录")).toBe("7");
  await clickScenario("模型输出");
  expect(parameters.at(-1)).toEqual({ dimension: "all", scenario: "output" });
  expect(notifications.error).toHaveBeenCalledWith("没有输出场景权限", expect.any(Object));
  expect(metric("已同步检测记录")).toBe("—");
  await allScenarios(); expect(metric("已同步检测记录")).toBe("10");
});

vi.mock("@/live/infra/query", async () => {
  const {useState}=await import("react");
  return {useQuery:()=>{const [query,setQuery]=useState<Record<string,string|undefined>>({});return [query,(patch:Record<string,string|undefined>)=>setQuery(previous=>({...previous,...patch}))];}};
});
