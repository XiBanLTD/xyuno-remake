import { SelectControl } from "@xinyuzhou/admin-ui";
import { authRequest } from "./admin-auth";
import { useEffect, useState } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { demoMode } from "../../demo/mode";
import { accountsRequest } from "../domains/accounts/admin-accounts-api";
import { ApiError, str, type Row } from "../infra/api";

type Part = { phone: string; code: string; id: string; request: string; until: number; unknown: boolean };
const blank = (): Part => ({ phone: "", code: "", id: "", request: "", until: 0, unknown: false });
type Side = "old" | "next";
export function BindPhone({ token, user, close, saved }: {token: string; user: Row; close: () => void; saved: () => void}) {
  const [parts, setParts] = useState(() => ({old: blank(), next: blank()}));
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [verify, setVerify] = useState(false);
  const [verifyMethod, setVerifyMethod] = useState<"password" | "token">("password");
  const [credential, setCredential] = useState("");
  const [retry, setRetry] = useState(false);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(Date.now);
  const path = "/" + encodeURIComponent(str(user.id));
  const sides: Side[] = user.phone_verified ? ["old", "next"] : ["next"];
  const update = (side: Side, values: Partial<Part>) =>
    setParts(prev => ({...prev, [side]: {...prev[side], ...values}}));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  async function send(side: Side) {
    const part = parts[side];
    if (!/^1[3-9]\d{9}$/.test(part.phone)) { setMessage("请输入 11 位中国大陆手机号。"); return; }
    const request = part.request || crypto.randomUUID();
    setBusy(true); setMessage("");
    update(side, {request});
    try {
      const reply = await accountsRequest(token, path + "/phone/challenges", { request_id: request,
        purpose: side === "old" ? "bind-old" : "bind-new", phone: "+86" + part.phone, revision: user.revision });
      if (typeof reply.challenge_id !== "string" || !reply.challenge_id ||
          typeof reply.retry_after !== "number" || !Number.isFinite(reply.retry_after) || reply.retry_after < 0)
        throw new ApiError("发码结果尚未确认。", 200, "", {}, true);
      const sentAt = Date.now();
      setNow(sentAt);
      update(side, {request: "", unknown: false, id: reply.delivery === "failed" ? "" : str(reply.challenge_id),
        until: sentAt + Number(reply.retry_after) * 1000, code: ""});
      if (reply.delivery === "failed") setMessage("短信发送失败，请在倒计时结束后重试。");
      else if (reply.delivery !== "sent") setMessage("发送结果待确认，收到验证码后即可填写。");
      else if (demoMode) setMessage("本机演示验证码 246810，五分钟内有效。");
    } catch (error) {
      const err = error as ApiError;
      if (err.status === 403 && err.code === "reauth_required") setVerify(true);
      const seconds = Number(err.retryAfter);
      if (err.status === 429 && Number.isFinite(seconds) && seconds > 0) {
        const receivedAt = Date.now();
        setNow(receivedAt); update(side, {until: receivedAt + seconds * 1000});
      }
      const unresolved = part.unknown || err.uncertain;
      update(side, {request: unresolved ? request : "", unknown: unresolved});
      setMessage(err.uncertain ? "未收到发送结果，请核实同一请求。" : err.message);
    } finally { setBusy(false); }
  }
  async function confirm() {
    setBusy(true); setRetry(false); setMessage("");
    try {
      await accountsRequest(token, path + "/phone/confirm", { phone: "+86" + parts.next.phone, challenge_id: parts.next.id, code: parts.next.code,
        ...(user.phone_verified ? {old_challenge_id: parts.old.id, old_code: parts.old.code} : {}), revision: user.revision });
      saved();
    } catch (error) {
      const err = error as ApiError;
      if (err.status === 403 && err.code === "reauth_required") setVerify(true);
      setUnknown(previous => previous || err.uncertain);
      setMessage(err.uncertain ? "绑定结果待核实，请先读取最新账号资料。" : err.message);
    } finally { setBusy(false); }
  }
  async function reauthenticate() {
    setBusy(true); setMessage("");
    try {
      await authRequest("reauth", "POST", token, { [verifyMethod]: credential });
      setCredential(""); setVerify(false); setMessage("已重新验证身份，请继续原验证码请求。");
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  async function reconcile() {
    setBusy(true);
    try {
      const result = await accountsRequest(token, path + "/phone/confirm/" + parts.next.id);
      if (result.bound === true) saved();
      else if (result.expired === true) { setUnknown(false); setMessage("本次绑定未完成，验证码已失效，请重新获取。"); }
      else { setRetry(true); setMessage("尚未查到绑定成功记录。可继续核实，或用同一组验证码再次确认。"); }
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  const pending = sides.some(side => parts[side].unknown);
  return <GuardedDialog title={user.phone_verified ? "更换手机号" : user.phone_masked ? "验证手机号" : "绑定手机号"} onClose={close}
    description="请使用最近五分钟内验证过的管理会话。绑定成功后，该账号需要重新登录。"
    dirty={!!credential || sides.some(side => Boolean(parts[side].phone || parts[side].code))} busy={busy || pending || unknown}
    footer={<>{unknown && retry && <Button disabled={busy || verify || pending} onClick={confirm}>继续同一绑定请求</Button>}<Button onClick={unknown ? reconcile : confirm}
      disabled={busy || verify || pending || (!unknown && sides.some(side => !parts[side].id || !/^\d{6}$/.test(parts[side].code)))}>
      {unknown ? "核实绑定结果" : "确认绑定"}</Button></>}>
    {sides.map(side => {
      const part = parts[side], wait = Math.max(0, Math.ceil((part.until - now) / 1000));
      const label = side === "old" ? "原手机号" : "新手机号";
      return <fieldset key={side} disabled={busy || verify || unknown || (pending && !part.unknown)} className="grid gap-2 text-sm">
        <label className="admin-form-field"><span className="font-medium">{label}（+86）</span><span className="admin-form-control"><Input type="tel" disabled={part.unknown} value={part.phone} maxLength={11}
          onChange={e => update(side, {...blank(), phone: e.target.value.trim()})} /></span></label>
        <label className="admin-form-field"><span className="font-medium">{label}验证码</span><span className="admin-form-control"><Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={part.code}
          disabled={part.unknown} onChange={e => update(side, {code: e.target.value})}/></span></label>
        <Button variant="outline" disabled={!part.phone || wait > 0} onClick={() => send(side)}>
          {wait ? wait + " 秒后重发" : part.unknown ? "核实同一发送请求" : "获取验证码"}</Button>
      </fieldset>;
    })}
    {verify && <fieldset disabled={busy} className="grid gap-3 text-sm">
      <p>当前管理会话需要重新验证身份，验证码和手机号会保留。</p>
      <label className="admin-form-field"><span className="font-medium">验证方式</span><span className="admin-form-control"><SelectControl
        aria-label="身份验证方式" value={verifyMethod} onValueChange={value => { setVerifyMethod(value as "password" | "token"); setCredential(""); }}>
        <option value="password">当前密码</option><option value="token">管理 Token</option>
      </SelectControl></span></label>
      <label className="admin-form-field"><span className="font-medium">当前身份凭据</span><span className="admin-form-control"><Input
        type="password" autoComplete="off" value={credential} onChange={event => setCredential(event.target.value)} /></span></label>
      <Button disabled={!credential} onClick={reauthenticate}>验证身份</Button>
    </fieldset>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </GuardedDialog>;
}
