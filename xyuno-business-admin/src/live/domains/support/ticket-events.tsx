import { useEffect, useRef, useState } from "react";
import { useAdmin } from "../../auth/session";
import { useAdminTarget, type AdminTarget } from "../../infra/target";
import { demoMode } from "../../../demo/mode";

export type TicketEventStatus = "connecting" | "live" | "reconnecting" | "denied" | "disabled";
export type TicketChange = { ticketId?: string };
type Subscriber = { status: (status: TicketEventStatus) => void; change: (event: TicketChange) => void };
const clients = new Map<string, TicketEventClient>();

// One connection per mounted target/session. Payloads invalidate HTTP reads; they never carry conversation content.
export class TicketEventClient {
  private subscribers = new Set<Subscriber>();
  private socket?: WebSocket;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private handshakeTimer?: ReturnType<typeof setTimeout>;
  private fallbackTimer?: ReturnType<typeof setInterval>;
  private cursor?: number;
  private changeTimer?: ReturnType<typeof setTimeout>;
  private pendingTickets = new Set<string>();
  private failures = 0;
  private stopped = false;
  private status: TicketEventStatus = "connecting";
  constructor(private target: AdminTarget, private token: string) {}
  get active() { return this.subscribers.size > 0; }
  subscribe(subscriber: Subscriber) {
    this.subscribers.add(subscriber);
    subscriber.status(this.status);
    if (this.subscribers.size === 1) {
      this.stopped = false;
      this.connect();
      this.fallbackTimer = setInterval(() => {
        if (this.status !== "live" && this.status !== "denied" && document.visibilityState !== "hidden") this.invalidate({});
      }, 30_000);
      window.addEventListener("online", this.resume);
      document.addEventListener("visibilitychange", this.resume);
    }
    return () => {
      this.subscribers.delete(subscriber);
      if (!this.subscribers.size) this.stop();
    };
  }
  private setStatus(status: TicketEventStatus) { this.status = status; for (const subscriber of this.subscribers) subscriber.status(status); }
  private invalidate(event: TicketChange) { for (const subscriber of this.subscribers) subscriber.change(event); }
  private queueChange(ticketId: string) {
    this.pendingTickets.add(ticketId);
    if (this.changeTimer !== undefined) return;
    this.changeTimer = setTimeout(() => {
      const ticketId = this.pendingTickets.size === 1 ? [...this.pendingTickets][0] : undefined;
      this.pendingTickets.clear(); this.changeTimer = undefined; this.invalidate({ ticketId });
    }, 150);
  }
  private resume = () => {
    if (document.visibilityState === "hidden" || this.status === "denied") return;
    this.invalidate({});
    if (!this.socket && !this.stopped) { clearTimeout(this.reconnectTimer); this.connect(); }
  };
  private connect() {
    if (this.stopped) return;
    this.setStatus(this.failures ? "reconnecting" : "connecting");
    const url = new URL(`${this.target.productBase}product/tickets/events/ws`, window.location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.socket = socket;
    const disconnected = (code: number) => {
      if (this.socket !== socket) return;
      clearTimeout(this.handshakeTimer); this.socket = undefined;
      if (this.stopped) return;
      if (code === 4001 || code === 4003 || code === 4401 || code === 4403) { this.setStatus("denied"); return; }
      this.setStatus("reconnecting");
      this.reconnectTimer = setTimeout(() => this.connect(), Math.min(30_000, 1000 * 2 ** Math.min(this.failures++, 5)));
    };
    const timeOut = (reason: string) => { disconnected(4000); socket.close(4000, reason); };
    this.handshakeTimer = setTimeout(() => timeOut("authentication timeout"), 10_000);
    socket.onopen = () => {
      if (!this.stopped && this.socket === socket) socket.send(JSON.stringify({ type: "auth", token: this.token, ...(this.cursor === undefined ? {} : { after_seq: this.cursor }) }));
    };
    socket.onmessage = event => {
      if (this.stopped || this.socket !== socket) return;
      let message: Record<string, unknown>;
      try { message = JSON.parse(String(event.data)); } catch { socket.close(4000, "invalid event"); return; }
      if (message.version !== Number(this.target.version.slice(1))) { socket.close(4003, "target version mismatch"); return; }
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = setTimeout(() => timeOut("notification timeout"), 15_000);
      if (message.type === "ready") {
        this.failures = 0; this.setStatus("live");
        this.invalidate({});
        return;
      }
      if (message.type === "reset") {
        const cursor = Number(message.cursor);
        if (Number.isSafeInteger(cursor) && cursor >= 0) { this.cursor = cursor; this.invalidate({}); }
        return;
      }
      const seq = Number(message.seq ?? message.cursor);
      if (!Number.isSafeInteger(seq) || seq < 0 || (this.cursor !== undefined && seq <= this.cursor)) return;
      this.cursor = seq;
      if (message.type === "ticket.updated" && typeof message.ticket_id === "string") this.queueChange(message.ticket_id);
    };
    socket.onerror = () => { /* close handles retry and visible fallback state. */ };
    socket.onclose = event => disconnected(event.code);
  }
  private stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer); clearTimeout(this.handshakeTimer); clearTimeout(this.changeTimer); clearInterval(this.fallbackTimer);
    this.pendingTickets.clear(); this.changeTimer = undefined;
    window.removeEventListener("online", this.resume); document.removeEventListener("visibilitychange", this.resume);
    const socket = this.socket; this.socket = undefined;
    socket?.close(1000, "subscription ended");
  }
}

export function useTicketEvents(enabled: boolean, onChange: (event: TicketChange) => void) {
  const { token } = useAdmin();
  const target = useAdminTarget();
  const callback = useRef(onChange); callback.current = onChange;
  const [status, setStatus] = useState<TicketEventStatus>("disabled");
  useEffect(() => {
    if (!enabled || !token || demoMode) { setStatus("disabled"); return; }
    const key = `${target.id}:${token}`;
    let client = clients.get(key);
    if (!client) { client = new TicketEventClient(target, token); clients.set(key, client); }
    const unsubscribe = client.subscribe({ status: setStatus, change: event => callback.current(event) });
    return () => { unsubscribe(); if (!client.active) clients.delete(key); };
  }, [enabled, token, target]);
  return status;
}
export function TicketRealtimeStatus({ status }: { status: TicketEventStatus }) {
  if (status === "disabled") return null;
  return <p role="status" className="text-xs text-muted-foreground">{status === "live" ? "实时消息已连接" : status === "denied" ? "实时消息权限已失效，请重新验证管理身份。" : status === "connecting" ? "正在连接实时消息…" : "实时消息连接中断，正在重连；每 30 秒同步一次，也可手动刷新。"}</p>;
}
