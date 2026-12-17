import { useEffect, useRef, useState } from "react";
import { adminRequest, ApiError, object, type Row } from "../../infra/api";
import { useAdmin } from "../../auth/session";
import { getActiveTarget, getTargetEpoch } from "../../infra/target";
import { ticketConversationApi } from "./ticket-conversation-api";

type PendingReply = { key: string; textHash: string };
export function useTicketReply(ticketId: string, onSent: (message: Row) => void) {
  const { token } = useAdmin();
  const origin = useRef({ target: getActiveTarget(), epoch: getTargetEpoch(), token }).current;
  const currentToken = useRef(token);
  currentToken.current = token;
  const adapter = ticketConversationApi;
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingReply>();
  const [error, setError] = useState("");
  const active = useRef(false);
  const storageKey = useRef<string | undefined>(undefined);
  const [restoring, setRestoring] = useState(true);
  useEffect(() => {
    let disposed = false;
    void crypto.subtle.digest("SHA-256", new TextEncoder().encode(origin.token)).then(digest => {
      if (disposed) return;
      const identity = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const key = `support-reply:${origin.target.id}:${identity}:${ticketId}`;
      storageKey.current = key;
      const saved = sessionStorage.getItem(key);
      if (saved) {
        const request = JSON.parse(saved) as PendingReply;
        if (typeof request.key !== "string" || typeof request.textHash !== "string") throw new Error("回复恢复记录无效，请核实原会话。");
        setPending(request);
      }
      setRestoring(false);
    }).catch(cause => { if (!disposed) setError((cause as Error).message); });
    return () => { disposed = true; };
  }, [origin, ticketId]);
  function sameSession() {
    if (origin.epoch !== getTargetEpoch() || origin.target.id !== getActiveTarget().id || origin.token !== currentToken.current) {
      setError("管理目标或会话已切换，请重新打开原会话后核实。"); return false;
    }
    return true;
  }
  function accepted(message: Row) {
    if (typeof message.id !== "string" || message.ticket_id !== ticketId)
      throw new ApiError("回复回执不完整，请核实原请求。", 0, "invalid_response", {}, true);
    sessionStorage.removeItem(storageKey.current!);
    setPending(undefined); onSent(message);
  }
  async function submit(text: string) {
    if (active.current || restoring || pending || !sameSession()) return;
    const request = { key: crypto.randomUUID(), textHash: "" };
    active.current = true; setBusy(true); setError("");
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      request.textHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      sessionStorage.setItem(storageKey.current!, JSON.stringify(request));
      const message = await adminRequest(origin.token, adapter.replyPath(ticketId), "POST", { text }, request.key, origin.target);
      if (sameSession()) accepted(message);
    } catch (cause) {
      const failure = cause as ApiError;
      const uncertain = failure.uncertain && !(failure.status === 409 && ["ticket_closed", "idempotency_conflict"].includes(failure.code)) ? request : undefined;
      if (!uncertain) sessionStorage.removeItem(storageKey.current!);
      setPending(uncertain);
      setError(failure.message);
    } finally { active.current = false; setBusy(false); }
  }
  async function reconcile() {
    if (active.current || !pending || !sameSession()) return;
    active.current = true; setBusy(true); setError("");
    try {
      const receipt = await adminRequest(origin.token, adapter.receiptPath(ticketId, pending.key, pending.textHash), "GET", undefined, undefined, origin.target);
      if (!sameSession()) return;
      if (receipt.found === true) accepted(object(receipt.result));
      else setError("尚未查到原请求回执，结果仍待核实，请稍后再查询。");
    } catch (cause) { setError((cause as Error).message); }
    finally { active.current = false; setBusy(false); }
  }
  return { busy, locked: restoring || busy || !!pending, uncertain: !!pending, error, submit, reconcile };
}
