// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TicketEventClient } from "@/live/domains/support/ticket-events";
import type { AdminTarget } from "@/live/infra/target";
class Socket {
  static all: Socket[] = [];
  onopen?: () => void; onmessage?: (event: { data: string }) => void; onclose?: (event: { code: number }) => void;
  sent: unknown[] = []; closed = false;
  constructor(public url: URL) { Socket.all.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close(code = 1000) { this.closed = true; this.onclose?.({ code }); }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
}
const target = { id: "v1-test", version: "v1", productBase: "/admin/v1/" } as AdminTarget;
beforeEach(() => { vi.useFakeTimers(); Socket.all = []; vi.stubGlobal("WebSocket", Socket); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
test("auth stays in the first frame, replay is deduplicated and reconnect resumes the last consumed cursor", () => {
  const change = vi.fn(), status = vi.fn();
  const client = new TicketEventClient(target, "secret"); const release = client.subscribe({ change, status });
  const first = Socket.all[0]; expect(String(first.url)).not.toContain("secret"); first.onopen?.();
  expect(first.sent[0]).toEqual({ type: "auth", token: "secret" });
  first.receive({ type: "ready", cursor: 20, version: 1 });
  first.receive({ type: "ticket.updated", seq: 11, ticket_id: "t1", version: 1 });
  first.receive({ type: "ticket.updated", seq: 11, ticket_id: "t1", version: 1 });
  vi.advanceTimersByTime(150);
  expect(change.mock.calls).toEqual([[{}], [{ ticketId: "t1" }]]);
  first.close(1006); vi.advanceTimersByTime(1000); const second = Socket.all[1]; second.onopen?.();
  expect(second.sent[0]).toEqual({ type: "auth", token: "secret", after_seq: 11 });
  second.receive({ type: "reset", cursor: 5, version: 1 });
  second.receive({ type: "ticket.updated", seq: 6, ticket_id: "t2", version: 1 });
  vi.advanceTimersByTime(150);
  expect(change).toHaveBeenLastCalledWith({ ticketId: "t2" });
  release(); expect(second.closed).toBe(true); vi.advanceTimersByTime(60_000); expect(Socket.all).toHaveLength(2);
});
test("subscribers share one connection; lost connection falls back to reads, permission closure stops retry", () => {
  const client = new TicketEventClient(target, "token"); const change = vi.fn(), status = vi.fn();
  const a = client.subscribe({ change, status }); const b = client.subscribe({ change: vi.fn(), status: vi.fn() });
  expect(Socket.all).toHaveLength(1); a(); expect(Socket.all[0].closed).toBe(false);
  const socket = Socket.all[0]; socket.close(1006); vi.advanceTimersByTime(30_000);
  // Remaining subscriber remains mounted while transport reconnects.
  expect(status).toHaveBeenCalledWith("connecting");
  b();
  const fallback = new TicketEventClient(target, "offline");
  const fallbackChange = vi.fn(); const stopFallback = fallback.subscribe({ change: fallbackChange, status: vi.fn() });
  vi.advanceTimersByTime(30_000); expect(fallbackChange).toHaveBeenCalledWith({}); stopFallback();
  const denied = new TicketEventClient(target, "revoked"); const release = denied.subscribe({ change, status });
  Socket.all.at(-1)!.close(4003); const count = Socket.all.length;
  vi.advanceTimersByTime(60_000); expect(Socket.all).toHaveLength(count); expect(status).toHaveBeenLastCalledWith("denied"); release();
});
test("version mismatch cannot notify readers", () => {
  const change = vi.fn(), status = vi.fn(); const client = new TicketEventClient(target, "token");
  const release = client.subscribe({ change, status });
  Socket.all[0].receive({ type: "ticket.updated", seq: 1, ticket_id: "old", version: 0 });
  expect(change).not.toHaveBeenCalled(); expect(status).toHaveBeenLastCalledWith("denied"); release();
});
test("a silent open transport leaves live state and reconnects from its checkpoint", () => {
  const status = vi.fn(); const client = new TicketEventClient(target, "token");
  const release = client.subscribe({ change: vi.fn(), status }); const first = Socket.all[0];
  first.onopen?.(); first.receive({ type: "ready", cursor: 12, version: 1 });
  first.receive({ type: "checkpoint", cursor: 12, version: 1 });
  vi.advanceTimersByTime(14_000); expect(status).toHaveBeenLastCalledWith("live");
  first.receive({ type: "checkpoint", cursor: 14, version: 1 });
  vi.advanceTimersByTime(14_000); expect(first.closed).toBe(false);
  first.close = () => { first.closed = true; }; // Closing handshake may itself stall on a dead connection.
  vi.advanceTimersByTime(1000); expect(first.closed).toBe(true); expect(status).toHaveBeenLastCalledWith("reconnecting");
  vi.advanceTimersByTime(1000); Socket.all[1].onopen?.();
  expect(Socket.all[1].sent[0]).toEqual({ type: "auth", token: "token", after_seq: 14 }); release();
});
