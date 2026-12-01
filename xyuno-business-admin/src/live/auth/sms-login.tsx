import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { LoginField } from "./login-field";
import { authRequest } from "./admin-auth";
import { ApiError, object } from "../infra/api";
import { demoMode } from "../../demo/mode";

export function useSmsLogin(active: boolean) {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState("");
  const [sending, setSending] = useState(false);
  const [deadline, setDeadline] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const requests = useRef(new Map<string, string>());
  const normalized = phone.trim().replace(/^\+86/, "");
  useEffect(() => {
    setEnabled(false);
    setPhone(""); setCode(""); setChallenge(""); setDeadline(0);
    if (!active) return;
    let current = true;
    setStatus("正在读取短信登录配置…");
    authRequest("config", "GET").then(config => {
      if (!current) return;
      const available = object(config.methods).sms === true;
      setEnabled(available);
      setStatus(available ? "" : "手机号验证码登录暂未开放");
    }).catch(() => { if (current) setStatus("暂时无法读取短信登录配置"); });
    return () => { current = false; };
  }, [active]);
  useEffect(() => {
    if (!deadline) { setSeconds(0); return; }
    function tick() {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) setDeadline(0);
    }
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [deadline]);
  function changePhone(next: string) {
    setPhone(next); setCode(""); setChallenge(""); setDeadline(0); setStatus("");
  }
  async function send() {
    if (!enabled || sending || deadline > Date.now()) return;
    if (!/^1[3-9]\d{9}$/.test(normalized)) { setStatus("请输入有效的中国大陆手机号"); return; }
    const unresolvedRequest = requests.current.get(normalized);
    setSending(true); setStatus(""); setChallenge(""); setCode("");
    try {
      const requestId = unresolvedRequest ?? crypto.randomUUID();
      requests.current.set(normalized, requestId);
      const result = await authRequest("sms/challenges", "POST", undefined,
        { purpose: "login", phone: "+86" + normalized, request_id: requestId });
      if (typeof result.challenge_id !== "string" || !result.challenge_id ||
          typeof result.retry_after !== "number" || !Number.isFinite(result.retry_after) || result.retry_after < 0) {
        throw new ApiError("发码结果尚未确认，请核实同一发送请求。", 200, "", {}, true);
      }
      setChallenge(result.challenge_id);
      setDeadline(Date.now() + result.retry_after * 1000);
      requests.current.delete(normalized);
      const feedback = demoMode ? "本机演示验证码 246810，五分钟内有效。" : "仅已绑定并验证的管理员手机号会收到验证码；未绑定请先用密码或 Token 登录后绑定。";
      setStatus(demoMode ? feedback : "如该手机号已绑定管理员，请查看短信。");
      toast.info(demoMode ? "演示验证码提醒" : "验证码发送提醒", { description: feedback });
    } catch (error) {
      const failure = error as ApiError;
      if (!failure.uncertain && !unresolvedRequest) requests.current.delete(normalized);
      const retry = Number(failure.retryAfter);
      if (failure.status === 429 && Number.isFinite(retry) && retry > 0)
        setDeadline(Date.now() + retry * 1000);
      setStatus(failure.uncertain ? "未收到发送结果，请核实同一发送请求；不会重复发码。" : failure.message);
    } finally { setSending(false); }
  }
  return { unresolved: requests.current.size > 0, pending: requests.current.has(normalized), enabled, status, phone, changePhone, code, setCode, sending, seconds, send,
    credentials: enabled && challenge && /^\d{6}$/.test(code) ? { challenge_id: challenge, code } : undefined };
}

export function SmsLoginFields({ sms, busy }: { sms: ReturnType<typeof useSmsLogin>; busy: boolean }) {
  return <fieldset disabled={!sms.enabled || busy || sms.sending} aria-describedby="sms-status" className="grid gap-4 text-sm">
    <LoginField id="login-phone" label="手机号" icon="smartphone" type="tel" data-bridge="phone" autoComplete="tel"
      value={sms.phone} onChange={e => sms.changePhone(e.target.value)} />
    <LoginField id="login-code" label="验证码" icon="otp" data-bridge="code" inputMode="numeric" autoComplete="one-time-code"
      maxLength={6} value={sms.code} onChange={e => sms.setCode(e.target.value)} className="pe-28"
      action={<Button type="button" variant="ghost" size="sm" className="absolute end-1.5 top-1/2 -translate-y-1/2 text-primary"
        disabled={!sms.enabled || sms.sending || sms.seconds > 0} onClick={sms.send}>
        {sms.sending ? "发送中…" : sms.seconds ? sms.seconds + " 秒后重发" : sms.pending ? "核实发送请求" : "获取验证码"}
      </Button>} />
    <p id="sms-status" role="status" className="text-muted-foreground empty:hidden">{sms.status}</p>
  </fieldset>;
}
