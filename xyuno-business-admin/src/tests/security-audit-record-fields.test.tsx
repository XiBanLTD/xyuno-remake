// @vitest-environment jsdom
import "./ui-controls";
import { chooseSelect } from "./ui-controls";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { ConversationAuditsPage } from "@/live/security-audit";
import { setAuditDemo } from "@/live/security-audit-data";
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: "record-fields-test", target: { version: "v1" } }) }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => undefined, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@/live/infra/query", () => ({ useQuery: () => [{}, () => {}] }));

test("记录字段分列、服务与场景独立，未知风险明确展示；筛选应用在请求边界", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); setAuditDemo(false);
  const calls: URL[] = [];
  const items = ["high", "medium", "low", "none", "provider_unknown"].map((risk_level, i) => ({ id: "r" + i, risk_level, account_id: i === 0 ? "account-a" : null, conversation_id: i === 0 ? "conversation-a" : null, data_id: "internal-only-" + i, request_time: "2026-12-02T01:00:00Z", service_code: i === 0 ? "query_security_check_pro" : i === 1 ? "response_security_check_pro" : "other_security_check" }));
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => { calls.push(new URL(raw, "http://localhost")); return Response.json({ items, total: 5 }); }));
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<ConversationAuditsPage />));
    const headers = [...host.querySelectorAll("thead th")].map(cell => cell.textContent);
    expect(headers).toContain("用户"); expect(headers).toContain("对象"); expect(headers).not.toContain("用户 / 对象");
    expect(headers.indexOf("检测时间")).toBe(headers.indexOf("操作") - 1);
    const row = host.querySelector("tbody tr")!;
    const cells = [...row.querySelectorAll("td")];
    expect(cells[headers.indexOf("用户")]?.textContent).toBe("account-a");
    expect(cells[headers.indexOf("对象")]?.textContent).toBe("conversation-a");
    expect(cells[headers.indexOf("检测服务")]?.textContent).toBe("AI 安全护栏");
    expect(cells[headers.indexOf("审核场景")]?.textContent).toBe("用户输入");
    for (const label of ["高风险", "中风险", "低风险", "无风险", "风险未确认"]) expect(host.querySelector("tbody")?.textContent).toContain(label);
    expect(host.querySelectorAll('tbody [data-slot="badge"]').length).toBe(10);
    expect(host.textContent).toContain("未关联对象"); expect(host.textContent).not.toContain("internal-only-"); expect(host.textContent).not.toContain("记录范围");
    const filter = (name: string) => [...host.querySelectorAll("label")].find(label => label.textContent?.startsWith(name))!.querySelector('[role="combobox"]')!;
    await chooseSelect(filter("关联状态"), "false"); await chooseSelect(filter("风险等级"), "high");
    const query = calls.at(-1)!.searchParams;
    expect(query.get("kind")).toBe("conversation_content"); expect(query.get("linked")).toBe("false"); expect(query.get("risk_level")).toBe("high"); expect(query.get("page")).toBe("1");
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
