// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ClientDiagnostics, type Diagnostic } from "@xinyuzhou/admin-ui/communication";
let host: HTMLDivElement, root: Root;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const layer = (status: "passed" | "failed" | "skipped" | "unavailable", message = "", duration_ms?: number) => ({ status, code: status, message, duration_ms });
const failedAtTls: Diagnostic = { id: "d1", created_at: "2026-11-26T02:00:00Z", layers: {
  icmp: layer("passed", "", 3), tcp: layer("passed", "", 5), tls: layer("failed", "证书与 TLS 名称不匹配"), application: layer("skipped", "前一步失败") } };
const steps = () => [...host.querySelectorAll('nav[aria-label="连通检测步骤"] li')];
test("each step shows what it checks; while checking the first step is marked in progress", async () => {
  await act(async () => root.render(<ClientDiagnostics />));
  expect(steps().map(li => li.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("检查目标主机能否到达")]));
  expect(host.textContent).toContain("尚未检测");
  await act(async () => root.render(<ClientDiagnostics checking />));
  expect(steps()[0].getAttribute("aria-current")).toBe("step");
  expect(steps()[0].textContent).toContain("检测中");
});
test("results are revealed in order and the pointer stops at the failed step", async () => {
  vi.useFakeTimers();
  await act(async () => root.render(<ClientDiagnostics diagnostic={failedAtTls} />));
  expect(steps().filter(li => li.getAttribute("data-complete") === "true")).toHaveLength(0);
  await act(async () => { vi.advanceTimersByTime(300); });
  expect(steps()[0].getAttribute("data-complete")).toBe("true");
  expect(steps()[1].getAttribute("data-complete")).toBe("false");
  await act(async () => { vi.advanceTimersByTime(900); });
  expect(steps().map(li => [li.getAttribute("data-complete"), li.getAttribute("data-failed")])).toEqual([
    ["true", "false"], ["true", "false"], ["false", "true"], ["false", "false"]]);
  expect(steps()[2].getAttribute("aria-current")).toBe("step");
  expect(steps()[2].textContent).toContain("证书与 TLS 名称不匹配");
  expect(steps()[3].textContent).toContain("未执行");
});
test("with reduced motion the final result is shown at once", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(window, "matchMedia", { value: globalThis.matchMedia, configurable: true });
  await act(async () => root.render(<ClientDiagnostics diagnostic={failedAtTls} />));
  expect(steps()[2].getAttribute("data-failed")).toBe("true");
});
