import { createContext, useContext, useEffect, useState, type ReactNode, type FormEvent } from "react";
import { adminRequest, ApiError } from "./api";
import { authRequest, readSession } from "./admin-auth";
import { SmsLoginFields, useSmsLogin } from "./sms-login";
import { LoginScene } from "./login-scene";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const legacy = import.meta.env.VITE_ADMIN_AUTH_MODE === "legacy";
const Context = createContext<{ token: string; logout: () => void }>({ token: "", logout: () => {} });
export const useAdmin = () => useContext(Context);

type Session = { token: string; expires?: number };
export function AdminSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>();
  const [verifiedToken, setVerifiedToken] = useState("");
  const [exitPending, setExitPending] = useState(false);
  const [mode, setMode] = useState<"password" | "sms" | "token">(legacy ? "token" : "password");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [missingUsername, setMissingUsername] = useState(false);
  const [missingSecret, setMissingSecret] = useState(false);
  const loggingIn = busy && !exitPending;
  const showLoginFields = !session || loggingIn;
  const sms = useSmsLogin(mode === "sms" && !session);
  function changeMode(value: typeof mode) {
    if (value === mode || busy || sms.sending) return;
    setMode(value);
    setVisible(false);
    setMissingUsername(false);
    setMissingSecret(false);
    setError("");
  }
  const secretLabel = mode === "token" ? "管理 Token" : "密码";
  useEffect(() => {
    try {
      localStorage.removeItem("xinyuzhou:operations-admin-session:v1");
    } catch {
      setError("浏览器限制了存储访问，请在浏览器设置中清除旧登录数据。");
    }
  }, []);
  useEffect(() => {
    if (!session) return;
    function expired() {
      setSession(undefined);
      setVerifiedToken("");
      setError("会话已失效，请重新登录。");
    }
    function unauthorized(event: Event) {
      if ((event as CustomEvent).detail === session?.token) expired();
    }
    window.addEventListener("business-admin-unauthorized", unauthorized);
    const timeout = session.expires ? window.setTimeout(expired, Math.max(0, session.expires - Date.now())) : undefined;
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("business-admin-unauthorized", unauthorized);
    };
  }, [session]);
  async function checkAccess(candidate: Session) {
    if (!legacy) await authRequest("me", "GET", candidate.token);
    await adminRequest(candidate.token, "product/overview");
    setVerifiedToken(candidate.token);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (!session && mode === "sms" && !sms.credentials) || (session && exitPending)) return;
    setExitPending(false);
    const form = event.currentTarget;
    const fields = new FormData(form);
    const username = String(fields.get("username") ?? "").trim();
    const secret = String(fields.get("secret") ?? "");
    if (!session && mode !== "sms") {
      const needsUsername = mode === "password" && !username;
      const needsSecret = !(mode === "token" ? secret.trim() : secret);
      setMissingUsername(needsUsername);
      setMissingSecret(needsSecret);
      if (needsUsername || needsSecret) {
        setError("");
        const field = form.elements.namedItem(needsUsername ? "username" : "secret");
        if (field instanceof HTMLInputElement) field.focus();
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      let candidate = session;
      if (!candidate) {
        const credentials = mode === "sms" ? sms.credentials : mode === "token" ? { token: secret.trim() } : { username, password: secret };
        candidate = legacy ? { token: secret.trim() } : readSession(await authRequest("login/" + mode, "POST", undefined, credentials));
        form.reset();
        setVisible(false);
        setSession(candidate);
      }
      await checkAccess(candidate);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setSession(undefined);
      setError(err instanceof ApiError && err.status === 403 ? "403 · 此账号没有运营管理权限。" : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    if (busy || !session) return;
    setVerifiedToken("");
    setExitPending(true);
    setBusy(true);
    setError("");
    try {
      if (!legacy) await authRequest("logout", "POST", session.token);
      setSession(undefined);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setSession(undefined);
      else setError("退出结果尚未确认，请重试退出。");
    } finally {
      setBusy(false);
    }
  }
  if (session && verifiedToken === session.token) return <Context.Provider value={{ token: session.token, logout }}><div key={session.token}>{children}</div></Context.Provider>;
  return <LoginScene>
    <header className="login-brand px-4 pt-4 pb-8 sm:px-6 lg:pt-6 lg:pb-12">
      <p className="text-xl font-semibold tracking-tight sm:text-2xl">XYUNO · 芯宇宙运营管理</p>
    </header>
    <main className="login-panel flex items-start justify-center px-4 pb-8 sm:px-6 lg:px-8">
      <form noValidate className="grid w-full max-w-md gap-5 rounded-3xl border border-foreground/10 bg-card/85 p-6 shadow-xl shadow-foreground/5 supports-[backdrop-filter]:bg-card/60 supports-[backdrop-filter]:backdrop-blur-xl sm:p-9" onSubmit={submit}>
        <header>
          <h1 aria-live="polite" className="text-2xl font-semibold">{loggingIn ? "正在登录…" : "管理员登录"}</h1>
        </header>
        {showLoginFields && <>
          {!legacy && <div role="group" aria-label="登录方式" className="flex flex-wrap gap-x-5">
            {([["password", "用户名密码"], ["sms", "手机号验证码"], ["token", "Token 登录"]] as const).map(([value, label]) =>
              <button key={value} type="button" disabled={busy || sms.sending} aria-pressed={mode === value}
                className="cursor-pointer py-2 text-sm text-muted-foreground underline-offset-8 focus-visible:outline-ring aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:underline disabled:cursor-default"
                onClick={() => changeMode(value)}>{label}</button>)}
          </div>}
          {mode === "sms" ? <SmsLoginFields sms={sms} busy={busy} /> :
          <fieldset key={mode} disabled={busy} className="grid gap-4 text-sm">
            {mode === "password" && <div className="grid gap-2">
              <label htmlFor="login-username">用户名</label>
              <Input id="login-username" name="username" autoComplete="username" required
                onChange={event => { if (event.target.value.trim()) setMissingUsername(false); }}
                aria-invalid={missingUsername || undefined}
                aria-describedby={missingUsername ? "username-error" : undefined} />
              {missingUsername && <p id="username-error" className="text-destructive" role="alert">请输入用户名</p>}
            </div>}
            <div className="grid gap-2">
              <label htmlFor="login-secret">{secretLabel}</label>
              <Input id="login-secret" name="secret" type={visible ? "text" : "password"} autoComplete={mode === "password" ? "current-password" : "off"} required
                onChange={event => { if (mode === "token" ? event.target.value.trim() : event.target.value) setMissingSecret(false); }}
                aria-invalid={missingSecret || undefined}
                aria-describedby={missingSecret ? "secret-error" : undefined} />
              {missingSecret && <p id="secret-error" className="text-destructive" role="alert">请输入{secretLabel}</p>}
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={visible} onChange={event => setVisible(event.target.checked)} />
              显示{mode === "password" ? "密码" : " Token"}
            </label>
          </fieldset>}
        </>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {(!session || !exitPending) && <Button disabled={busy || (!session && mode === "sms" && !sms.credentials)}>{showLoginFields ? "登录" : "重新验证运营权限"}</Button>}
        {!showLoginFields && <Button type="button" variant="outline" disabled={busy} onClick={logout}>退出并切换账号</Button>}
        {showLoginFields && <p className="text-xs text-muted-foreground">刷新页面后需要重新登录。</p>}
      </form>
    </main>
    <footer className="login-caption px-4 pt-2 pb-4 text-xs text-muted-foreground sm:px-6 lg:py-6">
      芯宇宙 · Business Administration
    </footer>
  </LoginScene>;
}
