import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authRequest } from "./admin-auth";
import { object } from "./api";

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
      setStatus("如该手机号已绑定管理员，请查看短信。");
    } catch (error) {
      setStatus((error as Error).message);
    } finally { setSending(false); }
  }
  return { enabled, status, phone, changePhone, code, setCode, sending, seconds, send,
    credentials: enabled && challenge && /^\d{6}$/.test(code) ? { challenge_id: challenge, code } : undefined };
}

export function SmsLoginFields({ sms, busy }: { sms: ReturnType<typeof useSmsLogin>; busy: boolean }) {
  return <fieldset disabled={!sms.enabled || busy || sms.sending} aria-describedby="sms-status" className="grid gap-4 text-sm">
    <div className="grid gap-2">
      <label htmlFor="login-phone">手机号</label>
      <Input id="login-phone" type="tel" autoComplete="tel" value={sms.phone} onChange={e => sms.changePhone(e.target.value)} />
    </div>
    <div className="grid gap-2">
      <label htmlFor="login-code">验证码</label>
      <div className="flex gap-2">
        <Input id="login-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={sms.code} onChange={e => sms.setCode(e.target.value)} />
        <Button type="button" variant="outline" disabled={!sms.enabled || sms.sending || sms.seconds > 0} onClick={sms.send}>
          {sms.sending ? "发送中…" : sms.seconds ? sms.seconds + " 秒后重发" : "获取验证码"}
        </Button>
      </div>
    </div>
    <p id="sms-status" role="status" className="text-muted-foreground">{sms.status}</p>
  </fieldset>;
}
