import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { LoginField } from "./login-field";
import { authRequest } from "./admin-auth";
import { object } from "./api";
import { demoMode } from "../demo/mode";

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
    setSending(true); setStatus(""); setChallenge(""); setCode("");
    try {
      const requestId = requests.current.get(normalized) ?? crypto.randomUUID();
      requests.current.set(normalized, requestId);
      const result = await authRequest("sms/challenges", "POST", undefined,
        { purpose: "login", phone: "+86" + normalized, request_id: requestId });
      if (typeof result.challenge_id !== "string" || !result.challenge_id ||
          typeof result.retry_after !== "number" || !Number.isFinite(result.retry_after)) {
        throw new Error("发码结果尚未确认，请重试获取验证码。");
      }
      setChallenge(result.challenge_id);
      setDeadline(Date.now() + result.retry_after * 1000);
      requests.current.delete(normalized);
      setStatus(demoMode ? "本机演示验证码 246810，五分钟内有效。" : "如该手机号已绑定管理员，请查看短信。");
    } catch (error) {
      setStatus((error as Error).message);
    } finally { setSending(false); }
  }
  return { enabled, status, phone, changePhone, code, setCode, sending, seconds, send,
    credentials: enabled && challenge && /^\d{6}$/.test(code) ? { challenge_id: challenge, code } : undefined };
}

export function SmsLoginFields({ sms, busy }: { sms: ReturnType<typeof useSmsLogin>; busy: boolean }) {
  return <fieldset disabled={!sms.enabled || busy || sms.sending} aria-describedby="sms-status" className="grid gap-4 text-sm">
    <LoginField id="login-phone" label="手机号" icon="smartphone" type="tel" autoComplete="tel"
      value={sms.phone} onChange={e => sms.changePhone(e.target.value)} />
    <LoginField id="login-code" label="验证码" icon="otp" inputMode="numeric" autoComplete="one-time-code"
      maxLength={6} value={sms.code} onChange={e => sms.setCode(e.target.value)} className="pe-28"
      action={<Button type="button" variant="ghost" size="sm" className="absolute end-1.5 top-1/2 -translate-y-1/2 text-primary"
        disabled={!sms.enabled || sms.sending || sms.seconds > 0} onClick={sms.send}>
        {sms.sending ? "发送中…" : sms.seconds ? sms.seconds + " 秒后重发" : "获取验证码"}
      </Button>} />
    <p id="sms-status" role="status" className="text-muted-foreground empty:hidden">{sms.status}</p>
  </fieldset>;
}
