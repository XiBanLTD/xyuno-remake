import { useRef, useState } from "react";
import { adminRequest, ApiError, object, type Row } from "../../infra/api";
import { useAdmin } from "../../auth/session";
import { getActiveTarget, getTargetEpoch } from "../../infra/target";
import { ticketConversationApi } from "./ticket-conversation-api";

type PendingReply = { key: string; text: string };
export function useTicketReply(ticketId: string, onSent: (message: Row) => void) {
  const { token } = useAdmin();
  const origin = useRef({ target: getActiveTarget(), epoch: getTargetEpoch(), token }).current;
  const adapter = ticketConversationApi;
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingReply>();
  const [error, setError] = useState("");
  const active = useRef(false);
  function sameSession() {
    if (origin.epoch !== getTargetEpoch() || origin.target.id !== getActiveTarget().id || origin.token !== token) {
      setError("管理目标或会话已切换，请重新打开原会话后核实。"); return false;
    }
    return true;
  }
  function accepted(message: Row) {
    if (typeof message.id !== "string" || message.ticket_id !== ticketId)
      throw new ApiError("回复回执不完整，请核实原请求。", 0, "invalid_response", {}, true);
    setPending(undefined); onSent(message);
  }
  async function submit(text: string) {
    if (active.current || pending || !sameSession()) return;
    const request = { key: crypto.randomUUID(), text };
    active.current = true; setBusy(true); setError("");
    try {
      accepted(await adminRequest(origin.token, adapter.replyPath(ticketId), "POST", { text }, request.key, origin.target));
    } catch (cause) {
      const failure = cause as ApiError;
      setPending(failure.uncertain && !(failure.status === 409 && ["ticket_closed", "idempotency_conflict"].includes(failure.code)) ? request : undefined);
      setError(failure.message);
    } finally { active.current = false; setBusy(false); }
  }
  async function reconcile() {
    if (active.current || !pending || !sameSession()) return;
    active.current = true; setBusy(true); setError("");
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.text));
      const textHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const receipt = await adminRequest(origin.token, adapter.receiptPath(ticketId, pending.key, textHash), "GET", undefined, undefined, origin.target);
      if (receipt.found === true) accepted(object(receipt.result));
      else setError("尚未查到原请求回执，结果仍待核实，请稍后再查询。");
    } catch (cause) { setError((cause as Error).message); }
    finally { active.current = false; setBusy(false); }
  }
  return { busy, locked: busy || !!pending, uncertain: !!pending, error, submit, reconcile };
}
