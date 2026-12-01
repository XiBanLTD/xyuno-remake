import { useEffect, useState } from "react";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { ApiError, str, type Row } from "../../api";
import { TicketConversation, type ConversationState } from "../../ticket-conversation";
import { useTicketEvents } from "../../ticket-events";
import { conclusionNames, stateNames, useCommand, WriteFeedback } from "../../workflows/shared";

export function useTicketOperations(enabled: boolean, onRefresh: () => void) {
  const navigate = useNavigate();
  const realtime = useTicketEvents(enabled, () => onRefresh());
  const [ticketOrderId, setTicketOrderId] = useState("");
  const [conversationState, setConversationState] = useState<ConversationState>({ dirty: false, busy: false });
  const ticketCommand = useCommand(result => {
    if (result.can_open_work_order === false) {
      onRefresh();
      toast.info("此客服工单已进入审核，当前账号无权查看。");
      return;
    }
    const id = result.work_order_id;
    if (result.can_open_work_order !== true || typeof id !== "string" || !id.trim()) {
      throw new ApiError("审核工单回执不完整，请核实原请求。", 0, "invalid_response", {}, true);
    }
    setTicketOrderId(id.trim());
  });
  useBlocker({ shouldBlockFn: () => ticketCommand.locked, enableBeforeUnload: () => ticketCommand.locked });
  useEffect(() => {
    if (!ticketOrderId || ticketCommand.locked) return;
    setTicketOrderId("");
    void navigate({ to: "/$module", params: { module: "work-orders" }, search: { source: "support", record: ticketOrderId } });
  }, [navigate, ticketOrderId, ticketCommand.locked]);
  const ensureTicket = (id: string) => ticketCommand.submit("product/tickets/" + encodeURIComponent(id) + "/ensure-review", {});
  return { realtime, conversationState, setConversationState, ticketCommand, ensureTicket };
}
export function TicketDetails({ row, command, onStateChange, onUpdate }: {
  row: Row;
  command: ReturnType<typeof useCommand>;
  onStateChange: (state: ConversationState) => void;
  onUpdate: (row: Row) => void;
}) {
  return <>
    <WriteFeedback command={command} />
    {row.work_order_state && <section aria-label="关联审核" className="grid gap-1 rounded-md border px-3 py-2 text-sm">
      <h3 className="font-medium">关联审核</h3>
      <p>{stateNames[str(row.work_order_state)] || str(row.work_order_state)} · {conclusionNames[str(row.work_order_conclusion)] || "尚无结论"}</p>
      {row.work_order_reason && <p className="whitespace-pre-wrap break-words">处理意见：{str(row.work_order_reason)}</p>}
    </section>}
    <TicketConversation key={str(row.id)} ticket={row} onStateChange={onStateChange} onUpdate={onUpdate} />
  </>;
}
