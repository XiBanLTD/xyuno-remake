import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { adminRequest, rows, str, type Row } from "../../infra/api";
import { useAdmin } from "../../auth/session";
import { useAdminTarget } from "../../infra/target";
import { TicketMessages } from "./ticket-messages";
import { useTicketReply } from "./ticket-reply";
import { ticketConversationApi } from "./ticket-conversation-api";
import { useTicketEvents, TicketRealtimeStatus } from "./ticket-events";

export type ConversationState = { dirty: boolean; busy: boolean };
export function TicketConversation({ ticket, onStateChange, onUpdate }: { ticket: Row; onStateChange: (state: ConversationState) => void; onUpdate?: (ticket: Row) => void }) {
  const { token } = useAdmin();
  const target = useAdminTarget();
  const adapter = ticketConversationApi;
  const ticketId = str(ticket.id);
  const [current, setCurrent] = useState(ticket);
  const [draft, setDraft] = useState("");
  const [readError, setReadError] = useState("");
  const [reading, setReading] = useState(false);
  const [sent, setSent] = useState(false);
  // Older pages the operator asked for, oldest first, and the cursor of the next older page (null when everything is loaded).
  const [older, setOlder] = useState<{ rows: Row[]; cursor: string | null }>({ rows: [], cursor: str(ticket.messages_next_cursor) && ticket.messages_has_more === true ? str(ticket.messages_next_cursor) : null });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const lifetime = useRef(0);
  const loading = useRef(false);
  const loadingOlderNow = useRef(false);
  const readSequence = useRef(0);
  const known = useRef(new Set<string>());
  const olderState = useRef(older);
  olderState.current = older;
  const refresh = useCallback(async (force = false) => {
    if (loading.current && !force) return;
    const generation = lifetime.current;
    const sequence = ++readSequence.current;
    const isCurrent = () => generation === lifetime.current && sequence === readSequence.current;
    loading.current = true; setReading(true);
    try {
      const result = await adminRequest(token, adapter.detailPath(ticketId));
      if (isCurrent()) {
        // The latest page is contiguous with the older pages already loaded unless a burst of new messages pushed its start past them;
        // then the older pages are dropped and the cursor restarts from this page.
        const first = rows(result.messages)[0];
        const gap = result.messages_has_more === true && first !== undefined && !known.current.has(str(first.id));
        if (gap || olderState.current.rows.length === 0)
          setOlder({ rows: [], cursor: result.messages_has_more === true && result.messages_next_cursor ? str(result.messages_next_cursor) : null });
        setCurrent(result); onUpdate?.(result); setReadError("");
      }
    } catch (error) {
      if (isCurrent()) setReadError((error as Error).message);
    } finally {
      if (isCurrent()) { loading.current = false; setReading(false); }
    }
  }, [token, adapter, ticketId, onUpdate]);
  const loadOlder = useCallback(async () => {
    const cursor = olderState.current.cursor;
    if (!cursor || loadingOlderNow.current) return;
    const generation = lifetime.current;
    loadingOlderNow.current = true; setLoadingOlder(true); setOlderError("");
    try {
      const result = await adminRequest(token, adapter.olderPath(ticketId, cursor));
      if (generation !== lifetime.current || olderState.current.cursor !== cursor) return;
      setOlder({ rows: [...rows(result.messages), ...olderState.current.rows],
        cursor: result.messages_has_more === true && result.messages_next_cursor ? str(result.messages_next_cursor) : null });
    } catch (error) {
      if (generation === lifetime.current) setOlderError((error as Error).message);
    } finally {
      if (generation === lifetime.current) { loadingOlderNow.current = false; setLoadingOlder(false); }
    }
  }, [token, adapter, ticketId]);
  const command = useTicketReply(ticketId, message => {
    setCurrent(previous => ({ ...previous, status: "answered", messages: [...rows(previous.messages).filter(item => item.id !== message.id), message] }));
    setDraft(""); setSent(true);
    // Sending has a confirmed result. A later read failure must not turn it into an unknown write.
    void refresh(true);
  });
  useBlocker({ shouldBlockFn: () => command.locked, enableBeforeUnload: () => command.locked });
  useEffect(() => {
    onStateChange({ dirty: draft.length > 0, busy: command.locked });
  }, [draft, command.locked, onStateChange]);
  useEffect(() => {
    return () => { lifetime.current++; loading.current = false; loadingOlderNow.current = false; };
  }, [token, ticketId, target.id]);
  const messages = useMemo(() => {
    const seen = new Set<string>();
    return [...older.rows, ...rows(current.messages)].filter(message => { const id = str(message.id); if (seen.has(id)) return false; seen.add(id); return true; });
  }, [older.rows, current.messages]);
  known.current = new Set(messages.map(message => str(message.id)));
  const realtime = useTicketEvents(true, event => { if (!event.ticketId || event.ticketId === ticketId) void refresh(true); });
  const closed = current.status === "closed";
  return <section className="grid min-w-0 gap-4" aria-label="客服会话">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-muted-foreground">{closed ? "会话已关闭" : current.status === "answered" ? "已回复，等待用户消息" : "等待客服回复"}</p>
      <Button variant="outline" size="sm" disabled={reading} onClick={() => void refresh()}>{reading ? "正在更新…" : "刷新对话"}</Button>
    </div>
    <TicketRealtimeStatus status={realtime} />
    {readError && <p role="alert" className="text-sm text-destructive">对话更新失败：{readError} 已保留当前内容。</p>}
    {older.cursor && <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <span>已显示最近 {messages.length} 条消息，还有更早的消息。</span>
      <Button variant="outline" size="sm" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? "正在加载…" : "加载更早的消息"}</Button>
    </div>}
    {olderError && <p role="alert" className="text-sm text-destructive">加载更早的消息失败：{olderError} 已保留当前内容。</p>}
    <TicketMessages key={`${target.id}:${ticketId}`} ticketId={ticketId} messages={messages} caption="对话记录" />
    <form className="grid gap-2 border-t pt-4" onSubmit={event => {
      event.preventDefault();
      if (draft.trim() && !command.locked && !closed) { setSent(false); void command.submit(draft); }
    }}>
      <label className="text-sm font-medium" htmlFor="support-reply">回复用户</label>
      <Textarea id="support-reply" value={draft} maxLength={4000} disabled={command.locked || closed}
        placeholder={closed ? "已关闭的会话不能回复" : "输入回复内容"}
        onChange={event => { setDraft(event.target.value); setSent(false); }} />
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-muted-foreground">{draft.length} / 4000</span>
        <Button type="submit" disabled={!draft.trim() || command.locked || closed}>{command.busy ? "正在发送…" : "发送回复"}</Button>
      </div>
      {sent && <p role="status" className="text-sm text-muted-foreground">回复已发送。</p>}
      {command.error && <p role="alert" className="text-sm text-destructive">{command.error}</p>}
      {command.uncertain && <div role="status" className="grid gap-2 rounded-md border p-3 text-sm">
        <p>未收到确定的发送结果。保留了原回复，请核实发送回执。</p>
        <Button type="button" variant="outline" disabled={command.busy} onClick={() => void command.reconcile()}>核实发送结果</Button>
      </div>}
    </form>
  </section>;
}
