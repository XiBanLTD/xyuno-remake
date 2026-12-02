// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { CardAuditsPage, ConversationAuditsPage, AuditSettingsPage } from "@/live/security-audit";
import { setAuditDemo } from "@/live/security-audit-data";
const state = vi.hoisted(() => ({ exportCsv: vi.fn(async () => 7) }));
vi.mock("@/live/security-audit-export", () => ({ downloadAuditCsv: state.exportCsv }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "records-ui-test", target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
let host: HTMLDivElement, root: Root;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); setAuditDemo(true); state.exportCsv.mockReset(); state.exportCsv.mockResolvedValue(7); vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) { const width = this.tagName === "TH" ? 170 : 800; return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 40, width, height: 40, toJSON: () => ({}) }; }); vi.stubGlobal("fetch", vi.fn()); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); setAuditDemo(false); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const render = (page: React.ReactNode) => act(async () => root.render(page));
const click = (text: string) => act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === text)!.click());

test("记录页使用共享列设置/可键盘调列宽/连续页序号，移除模式切换整栏", async () => {
  await render(<ConversationAuditsPage />);
  expect(host.querySelectorAll('[aria-label="编辑列"]')).toHaveLength(1);
  const resizer = host.querySelector('[role="separator"][aria-label="检测时间列宽"]')!;
  const before = Number(resizer.getAttribute("aria-valuenow"));
  await act(async () => resizer.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(Number(host.querySelector('[role="separator"][aria-label="检测时间列宽"]')!.getAttribute("aria-valuenow"))).toBe(before + 8);
  expect(host.querySelector("thead")?.textContent).toContain("序号");
  expect(host.querySelector('[data-slot="table-container"]')?.className).not.toContain("max-h");
  expect((host.querySelector("table") as HTMLTableElement).style.minWidth).toBe("100%");
  expect(host.textContent).not.toContain("演示数据");
  expect(host.textContent).not.toContain("切回真实数据"); expect(host.textContent).not.toContain("查看演示数据");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑列"]')!.click());
  expect(document.querySelector('[data-radix-popper-content-wrapper]')?.textContent).toContain("检测时间");
  expect(fetch).not.toHaveBeenCalled();
});
test("导出按当前完整筛选参数请求，移除分页并保留演示来源", async () => {
  await render(<ConversationAuditsPage />);
  const risk = [...host.querySelectorAll("label")].find(label => label.textContent?.startsWith("风险等级"))!.querySelector('[role="combobox"]')!;
  await chooseSelect(risk, "high");
  await click("导出 CSV");
  const [token, path, demo] = state.exportCsv.mock.calls[0] as unknown as [string, string, boolean];
  const url = new URL(path, "http://localhost");
  expect(token).toBe("records-ui-test"); expect(demo).toBe(true);
  expect(url.pathname).toBe("/records/export"); expect(url.searchParams.get("kind")).toBe("all"); expect(url.searchParams.get("risk_level")).toBe("high");
  expect(url.searchParams.has("page")).toBe(false); expect(url.searchParams.has("page_size")).toBe(false);
  expect(host.textContent).toContain("已导出 7 条记录"); expect(fetch).not.toHaveBeenCalled();
});
test("导出超过范围等错误保留筛选与列表，不显示成功回执", async () => {
  state.exportCsv.mockRejectedValue(new Error("导出超过 5000 条，请缩小筛选范围。"));
  await render(<CardAuditsPage />); await click("导出 CSV");
  expect(host.textContent).toContain("请缩小筛选范围"); expect(host.textContent).not.toContain("已导出 7"); expect(host.querySelector("tbody tr")).not.toBeNull();
});
test("演示设置完整展示连接/调度/健康/任务/能力，所有真实操作禁止且说明可键盘打开", async () => {
  await render(<AuditSettingsPage />);
  for (const name of ["连接概况", "同步调度", "运行健康", "同步任务", "审计能力", "数据关联"]) expect(host.querySelector(`[aria-label="${name}"]`)).not.toBeNull();
  expect(host.querySelector('[aria-label="同步任务"] tbody')?.querySelectorAll("tr")).toHaveLength(3);
  expect(host.textContent).not.toContain("演示连接"); expect(host.textContent).not.toContain("只读样例"); expect(host.textContent).not.toContain("AK已配置");
  for (const name of ["验证连接", "编辑同步设置", "同步一批历史结果"]) { const button = [...host.querySelectorAll("button")].find(button => button.textContent === name)!; expect(button.disabled).toBe(true); expect(button.title).toContain("当前环境未启用云端写入"); }
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="查看接入说明"]')!.click());
  expect(document.querySelector('[aria-label="接入说明"]')?.textContent).toContain("仅读取已有检测结果");
  expect(fetch).not.toHaveBeenCalled();
});

vi.mock("@/live/infra/query", () => ({ useQuery: () => [{}, () => {}] }));
