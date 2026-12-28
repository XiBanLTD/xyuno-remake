// @vitest-environment jsdom
import { act } from "react";
import { webcrypto } from "node:crypto";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const state = vi.hoisted(() => ({ request: vi.fn(), token: "operator", target: { id: "v1-local", version: "v1", configured: true }, epoch: 1, change: undefined as undefined | ((event: { ticketId?: string }) => void) }));
vi.mock("@/live/auth/session", () => ({ useAdmin: () => ({ token: state.token }) }));
vi.mock("@/live/infra/target", () => ({ useAdminTarget: () => state.target, getActiveTarget: () => state.target, getTargetEpoch: () => state.epoch }));
vi.mock("@/live/infra/api", async original => ({ ...await original<typeof import("@/live/infra/api")>(), adminRequest: state.request }));
vi.mock("@tanstack/react-router", () => ({ useBlocker: () => {} }));
vi.mock("@/live/shared/panel", () => ({ Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/live/domains/support/ticket-events", () => ({ useTicketEvents: (_enabled: boolean, callback: (event: { ticketId?: string }) => void) => { state.change = callback; return "live"; }, TicketRealtimeStatus: () => null }));
import { TicketConversation } from "@/live/domains/support/ticket-conversation";
import { ApiError } from "@/live/infra/api";
let host: HTMLDivElement, root: Root;
const changed = vi.fn();
const ticket = { id: "t1", status: "open", messages: [{ id: "m1", author_role: "user", text: "请帮忙", created_at: "2026-11-27T00:00:00.000Z" }] };
beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers(); vi.stubGlobal("crypto", webcrypto); state.request.mockReset(); changed.mockReset(); state.token = "operator"; state.epoch = 1;
  state.target = { id: "v1-local", version: "v1", configured: true };
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });
async function mount() { await act(async () => root.render(<TicketConversation ticket={ticket} onStateChange={changed} />)); }
// Flush React on each poll; waiting inside one act prevents pending renders from committing.
async function waitForReact(assertion: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {});
    assertion();
  });
}
async function input(text: string) {
  await waitForReact(() => expect(host.querySelector("textarea")!.disabled).toBe(false));
  const node = host.querySelector("textarea")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(node, text); node.dispatchEvent(new Event("input", { bubbles: true })); });
}
// Sending hashes the text with WebCrypto, which settles outside React's act queue; under a loaded test run it can
// finish after a single act. Wait for the POST itself and one more commit instead of assuming one tick is enough.
async function send(settled?: () => void) {
  const posts = () => state.request.mock.calls.filter(call => call[2] === "POST").length;
  const before = posts();
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await waitForReact(settled ?? (() => expect(posts()).toBeGreaterThan(before)));
  await act(async () => {});
}
async function click(text: string) { await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === text)!.click()); }
test("confirmed reply remains sent when the following detail refresh fails", async () => {
  state.request.mockImplementation(async (_: string, _path: string, method = "GET") => {
    if (method === "POST") return { id: "reply1", ticket_id: "t1", text: "已收到", author_role: "operator" };
    throw new ApiError("read unavailable", 503);
  });
  await mount(); await input("已收到"); expect(changed).toHaveBeenLastCalledWith({ dirty: true, busy: false }); await send();
  expect(host.textContent).toContain("回复已发送"); expect(host.textContent).toContain("对话更新失败");
  expect(host.querySelector("textarea")!.value).toBe(""); expect(host.textContent).not.toContain("核实发送结果");
  expect(state.request.mock.calls.filter(call => call[2] === "POST")).toHaveLength(1);
});
test("unknown reply queries its original receipt without another POST, absent receipt stays protected", async () => {
  state.request.mockRejectedValueOnce(new ApiError("connection lost", 0, "network_error", {}, true));
  await mount(); await input("原回复"); await send();
  const sent = state.request.mock.calls[0]; const key = sent[4];
  expect(host.querySelector("textarea")!.value).toBe("原回复"); expect(changed).toHaveBeenLastCalledWith({ dirty: true, busy: true });
  state.request.mockResolvedValueOnce({ found: false }); await click("核实发送结果");
  await waitForReact(() => expect(state.request).toHaveBeenCalledTimes(2));
  expect(state.request.mock.calls[1][1]).toContain(`request_id=${key}`);
  expect(state.request.mock.calls[1][1]).toMatch(/text_sha256=[a-f0-9]{64}/);
  expect(state.request.mock.calls[1][1]).not.toContain(encodeURIComponent("原回复")); expect(host.textContent).toContain("仍待核实");
  state.request.mockImplementation(async (_: string, path: string) => path.includes("receipt") ? { found: true, result: { id: "r1", ticket_id: "t1", text: "原回复" } } : ticket);
  await click("核实发送结果");
  await waitForReact(() => expect(host.textContent).toContain("回复已发送")); expect(changed).toHaveBeenLastCalledWith({ dirty: false, busy: false });
  expect(state.request.mock.calls.filter(call => call[2] === "POST")).toHaveLength(1);
});
test("realtime events update messages without clearing draft", async () => {
  state.request.mockResolvedValue({ ...ticket, messages: [...ticket.messages, { id: "m2", author_role: "user", text: "补充问题" }] });
  await mount(); await input("正在写回复"); await act(async () => state.change?.({ ticketId: "t1" }));
  expect(host.textContent).toContain("补充问题"); expect(host.querySelector("textarea")!.value).toBe("正在写回复");
  await act(async () => root.unmount()); const count = state.request.mock.calls.length;
  await act(async () => vi.advanceTimersByTime(10000)); expect(state.request).toHaveBeenCalledTimes(count);
  root = createRoot(host);
});
test("a stale detail result cannot update the unmounted conversation", async () => {
  let finish!: (value: unknown) => void;
  state.request.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await mount(); await act(async () => state.change?.({ ticketId: "t1" })); await act(async () => root.unmount());
  await act(async () => finish({ ...ticket, messages: [{ id: "stale", text: "过期消息" }] }));
  expect(host.textContent).toBe(""); root = createRoot(host);
});
test("a pre-send event read cannot overwrite the accepted reply and triggers an immediate fresh read", async () => {
  let oldRead!: (value: unknown) => void;
  let gets = 0;
  state.request.mockImplementation(async (_: string, _path: string, method = "GET") => {
    if (method === "POST") return { id: "reply-new", ticket_id: "t1", text: "新回复", author_role: "operator" };
    if (++gets === 1) return new Promise(resolve => { oldRead = resolve; });
    return { ...ticket, status: "answered", messages: [...ticket.messages, { id: "reply-new", text: "新回复", author_role: "operator" }] };
  });
  await mount(); await act(async () => state.change?.({ ticketId: "t1" })); await input("新回复"); await send();
  expect(gets).toBe(2); expect(host.textContent).toContain("新回复");
  await act(async () => oldRead(ticket)); expect(host.textContent).toContain("新回复");
});
test("each confirmed new reply gets a fresh operation identity", async () => {
  let replies = 0;
  state.request.mockImplementation(async (_: string, _path: string, method = "GET", body?: { text: string }) => method === "POST"
    ? { id: `reply-${++replies}`, ticket_id: "t1", text: body!.text, author_role: "operator" }
    : ticket);
  await mount(); await input("第一次回复"); await send(); await input("第二次回复"); await send();
  const posts = state.request.mock.calls.filter(call => call[2] === "POST");
  expect(posts).toHaveLength(2); expect(posts[0][4]).toBeTruthy(); expect(posts[1][4]).not.toBe(posts[0][4]);
});
test("a 4000-character Chinese reply reconciles through a short hash URL without disclosing its text", async () => {
  const text = "中".repeat(4000);
  state.request.mockRejectedValueOnce(new ApiError("connection lost", 0, "network_error", {}, true));
  await mount(); await input(text); await send();
  state.request.mockResolvedValueOnce({ found: false }); await click("核实发送结果");
  await waitForReact(() => expect(state.request).toHaveBeenCalledTimes(2));
  const path = String(state.request.mock.calls[1][1]);
  expect(path.length).toBeLessThan(256); expect(path).toMatch(/text_sha256=[a-f0-9]{64}$/);
  expect(path).not.toContain("%E4%B8%AD"); expect(host.querySelector("textarea")!.value).toBe(text);
});

test("message timestamps display China local time instead of raw UTC ISO", async () => {
  await mount();
  expect(host.textContent).toContain("2026/11/27 08:00:00");
  expect(host.textContent).not.toContain("2026-11-27T00:00:00.000Z");
});

test("unknown reply survives reopening and resolves only its original receipt", async () => {
  state.request.mockRejectedValueOnce(new ApiError("lost", 0, "network_error", {}, true));
  await mount(); await input("恢复原回复"); await send();
  const originalKey = state.request.mock.calls[0][4];
  await act(async () => root.unmount()); root = createRoot(host);
  await mount();
  await waitForReact(() => expect(host.textContent).toContain("核实发送结果"));
  state.request.mockResolvedValueOnce({ found: true, result: { id: "restored", ticket_id: "t1", text: "恢复原回复" } });
  state.request.mockResolvedValueOnce(ticket);
  await click("核实发送结果");
  await waitForReact(() => expect(host.textContent).toContain("回复已发送"));
  expect(state.request.mock.calls.filter(call => call[2] === "POST")).toHaveLength(1);
  expect(String(state.request.mock.calls[1][1])).toContain(originalKey);
  expect(sessionStorage.length).toBe(0);
});
test("another authenticated session cannot recover a different operator's pending reply", async () => {
  state.request.mockRejectedValueOnce(new ApiError("lost", 0, "network_error", {}, true));
  await mount(); await input("原会话消息"); await send();
  await act(async () => root.unmount()); root = createRoot(host); state.token = "another-session";
  await mount();
  await waitForReact(() => expect(host.querySelector("textarea")!.disabled).toBe(false));
  expect(host.textContent).not.toContain("核实发送结果");
  expect(state.request).toHaveBeenCalledTimes(1);
});
test("unavailable recovery storage blocks sending without claiming success", async () => {
  await mount(); await input("不能丢失请求身份");
  const originalStorage = sessionStorage;
  vi.stubGlobal("sessionStorage", { getItem: originalStorage.getItem.bind(originalStorage), removeItem: originalStorage.removeItem.bind(originalStorage), setItem: () => { throw new Error("storage unavailable"); } });
  await send(() => expect(host.textContent).toContain("storage unavailable"));
  expect(state.request).not.toHaveBeenCalled();
  expect(host.textContent).toContain("storage unavailable");
  expect(host.textContent).not.toContain("回复已发送");
  vi.stubGlobal("sessionStorage", originalStorage);
});
test("a confirmed response after identity changes cannot update the new session", async () => {
  let finish!: (value: unknown) => void;
  state.request.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await mount(); await input("旧身份回复"); await send();
  state.token = "new-session"; await mount();
  await act(async () => finish({ id: "late", ticket_id: "t1", text: "旧身份回复" }));
  expect(host.textContent).not.toContain("回复已发送");
  expect(sessionStorage.length).toBe(1);
});
// PG13：详情只带最近一页消息；更早的消息按游标逐页加载，实时刷新不丢已加载的更早消息。
const paged = { ...ticket, messages: [{ id: "m5", author_role: "user", text: "最近一条", created_at: "2026-11-27T00:00:05.000Z" }], messages_has_more: true, messages_next_cursor: "m5" };
async function mountPaged(value = paged) { await act(async () => root.render(<TicketConversation ticket={value} onStateChange={changed} />)); }
test("older messages load page by page above the newest ones until none remain", async () => {
  let release!: (value: unknown) => void;
  state.request.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  await mountPaged();
  expect(host.textContent).toContain("已显示最近 1 条消息，还有更早的消息。");
  await click("加载更早的消息");
  expect(state.request.mock.calls[0][1]).toBe("product/tickets/t1?message_cursor=m5");
  const loading = [...host.querySelectorAll("button")].find(button => button.textContent === "正在加载…")!;
  expect(loading.disabled).toBe(true);
  await act(async () => loading.click()); expect(state.request).toHaveBeenCalledTimes(1);
  await act(async () => release({ ...ticket, messages: [{ id: "m3", text: "较早消息" }, { id: "m4", text: "较早消息二" }], messages_has_more: true, messages_next_cursor: "m3" }));
  const order = [...host.querySelectorAll("article")].map(node => node.textContent ?? "");
  expect(order).toHaveLength(3); expect(order[0]).toContain("较早消息"); expect(order[1]).toContain("较早消息二"); expect(order[2]).toContain("最近一条");
  expect(host.textContent).toContain("已显示最近 3 条消息");
  state.request.mockResolvedValueOnce({ ...ticket, messages: [{ id: "m1", text: "最早消息" }], messages_has_more: false, messages_next_cursor: null });
  await click("加载更早的消息");
  expect(state.request.mock.calls[1][1]).toBe("product/tickets/t1?message_cursor=m3");
  await waitForReact(() => expect(host.textContent).toContain("最早消息"));
  expect(host.textContent).not.toContain("加载更早的消息"); expect(host.textContent).not.toContain("还有更早的消息");
});
test("a failed older-page read keeps the shown messages and can be retried", async () => {
  state.request.mockRejectedValueOnce(new ApiError("read unavailable", 503));
  await mountPaged(); await click("加载更早的消息");
  await waitForReact(() => expect(host.textContent).toContain("加载更早的消息失败：read unavailable"));
  expect(host.textContent).toContain("最近一条");
  state.request.mockResolvedValueOnce({ ...ticket, messages: [{ id: "m4", text: "重试读到的消息" }], messages_has_more: false, messages_next_cursor: null });
  await click("加载更早的消息");
  await waitForReact(() => expect(host.textContent).toContain("重试读到的消息")); expect(host.textContent).not.toContain("加载更早的消息失败");
});
test("a realtime refresh keeps loaded older messages when the newest page still overlaps them", async () => {
  state.request.mockResolvedValueOnce({ ...ticket, messages: [{ id: "m4", text: "较早消息" }], messages_has_more: true, messages_next_cursor: "m4" });
  await mountPaged(); await click("加载更早的消息"); await waitForReact(() => expect(host.textContent).toContain("较早消息"));
  state.request.mockResolvedValueOnce({ ...ticket, messages: [{ id: "m4", text: "较早消息" }, { id: "m5", text: "最近一条" }, { id: "m6", text: "新消息" }], messages_has_more: true, messages_next_cursor: "m4" });
  await act(async () => state.change?.({ ticketId: "t1" }));
  await waitForReact(() => expect(host.textContent).toContain("新消息"));
  expect([...host.querySelectorAll("article")]).toHaveLength(3); expect(host.textContent).toContain("加载更早的消息");
  state.request.mockResolvedValueOnce({ ...ticket, messages: [{ id: "m1", text: "最早消息" }], messages_has_more: false, messages_next_cursor: null });
  await click("加载更早的消息");
  expect(state.request.mock.calls.at(-1)![1]).toBe("product/tickets/t1?message_cursor=m4");
});
test("a refresh whose newest page no longer touches the loaded messages restarts from that page", async () => {
  state.request.mockResolvedValueOnce({ ...ticket, messages: [{ id: "m4", text: "较早消息" }], messages_has_more: true, messages_next_cursor: "m4" });
  await mountPaged(); await click("加载更早的消息"); await waitForReact(() => expect(host.textContent).toContain("较早消息"));
  state.request.mockResolvedValueOnce({ ...ticket, messages: [{ id: "m900", text: "很晚的消息" }], messages_has_more: true, messages_next_cursor: "m900" });
  await act(async () => state.change?.({ ticketId: "t1" }));
  await waitForReact(() => expect(host.textContent).toContain("很晚的消息"));
  expect(host.textContent).not.toContain("较早消息"); expect([...host.querySelectorAll("article")]).toHaveLength(1);
  state.request.mockResolvedValueOnce({ ...ticket, messages: [{ id: "m899", text: "补上的消息" }], messages_has_more: false, messages_next_cursor: null });
  await click("加载更早的消息");
  expect(state.request.mock.calls.at(-1)![1]).toBe("product/tickets/t1?message_cursor=m900");
});
test("a ticket from a backend without paging fields shows no load button", async () => {
  await mount();
  expect(host.textContent).not.toContain("加载更早的消息");
});
