import { createContext, useContext, useEffect, useState, type ReactNode, type FormEvent } from "react";
import { adminRequest, ApiError, object, str, type Row } from "./api";
import { authRequest, readSession } from "./admin-auth";
import { SmsLoginFields, useSmsLogin } from "./sms-login";
import { LoginScene } from "./login-scene";
import { LoginFieldIcon } from "./login-field-icon";
import { LoginField } from "./login-field";
import { Button } from "@/components/ui/button";
import { demoMode } from "../demo/mode";

const legacy = !demoMode && import.meta.env.VITE_ADMIN_AUTH_MODE === "legacy";
const Context = createContext<{ token: string; profile: Row; loginMethod: string; setProfile: (value: Row) => void; logout: () => void; passwordSaved: () => void }>({ token: "", profile: {}, loginMethod: "", setProfile: () => {}, logout: () => {}, passwordSaved: () => {} });
export const useAdmin = () => useContext(Context);

type Session = { token: string; expires?: number };
export function AdminSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>();
  const [profile, setProfile] = useState<Row>({});
  const [loginMethod, setLoginMethod] = useState("");
  const [verifiedToken, setVerifiedToken] = useState("");
  const [exitPending, setExitPending] = useState(false);
  const [mode, setMode] = useState<"password" | "sms" | "token">(legacy ? "token" : "password");
  const [notice, setNotice] = useState("");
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
  const visibilityLabel = `${visible ? "隐藏" : "显示"}${secretLabel}`;
  useEffect(() => {
    if (demoMode) return;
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
    if (!legacy) {
      const me = await authRequest("me", "GET", candidate.token);
      setProfile({ ...object(me.principal), ...object(me.profile) });
      setLoginMethod(str(me.login_method));
    }
    await adminRequest(candidate.token, "product/overview");
    setVerifiedToken(candidate.token);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (!session && mode === "sms" && !sms.credentials) || (session && exitPending)) return;
    setExitPending(false);
    setNotice("");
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
        const credentials = mode === "sms" ? sms.credentials : mode === "token" ? { token: secret.trim() } : username.startsWith("+86") ? { phone: username, password: secret } : { username, password: secret };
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
  function passwordSaved() {
    setSession(undefined);
    setVerifiedToken("");
    setExitPending(false);
    setMode("password");
    setVisible(false);
    setError("");
    setNotice("密码已保存，请使用新密码重新登录。");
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
  if (session && verifiedToken === session.token) return <Context.Provider value={{ token: session.token, profile, loginMethod, setProfile, logout, passwordSaved }}><div key={session.token}>{children}</div></Context.Provider>;
  return <LoginScene>
    <header className="login-brand px-4 pt-4 sm:px-6 sm:pt-6">
      <p className="text-xl font-semibold tracking-tight">XB · 芯伴</p>
    </header>
    <main className="login-panel flex justify-center px-4 py-4 sm:px-6 lg:px-8 lg:py-10">
      <form noValidate className="grid w-full max-w-md gap-5 rounded-3xl border border-foreground/10 bg-card/85 p-6 shadow-xl shadow-foreground/5 supports-[backdrop-filter]:bg-card/60 supports-[backdrop-filter]:backdrop-blur-xl sm:p-9" onSubmit={submit}>
        <header className="grid justify-items-center gap-3 text-center">
          <h1 className="flex items-center justify-center gap-3 text-lg font-semibold tracking-tight sm:text-xl">
            <span className="flex items-center gap-2 text-primary">
              <img src={`${import.meta.env.BASE_URL}brand/starcore.svg`} alt="" width="32" height="32" className="size-8" />
              芯宇宙
            </span>
            <span className="border-s border-border ps-3">业务管理台</span>
          </h1>
          <p className="text-sm tracking-wide text-muted-foreground">连接每一份创意</p>
        </header>
        {showLoginFields && <>
          {demoMode && <div className="rounded-md border bg-muted/40 p-3 text-xs leading-6">
            <strong className="block">本机业务管理演示</strong>
            {mode === "password" ? "用户名 demo · 密码 DemoAdmin123!" :
              mode === "token" ? "演示 Token：demo-root-token" : "手机号 13900000000 · 本机演示验证码 246810"}
          </div>}
          {!legacy && <div role="group" aria-label="登录方式" className="grid grid-cols-3 border-b border-border">
            {([["password", "密码登录"], ["sms", "手机号验证码"], ["token", "Token 登录"]] as const).map(([value, label]) =>
              <button key={value} type="button" disabled={busy || sms.sending} aria-pressed={mode === value}
                className="relative cursor-pointer py-3 text-center text-sm text-muted-foreground hover:text-foreground focus-visible:outline-ring aria-pressed:font-semibold aria-pressed:text-primary aria-pressed:after:absolute aria-pressed:after:inset-x-3 aria-pressed:after:-bottom-px aria-pressed:after:h-0.5 aria-pressed:after:rounded-full aria-pressed:after:bg-primary disabled:cursor-default"
                onClick={() => changeMode(value)}>{label}</button>)}
          </div>}
          {mode === "sms" ? <SmsLoginFields sms={sms} busy={busy} /> :
          <fieldset key={mode} disabled={busy} className="grid gap-4 text-sm">
            {mode === "password" && <div className="grid gap-2">
              <LoginField id="login-username" label="用户名或手机号" icon="user" name="username" autoComplete="username" required
                onChange={event => { if (event.target.value.trim()) setMissingUsername(false); }}
                aria-invalid={missingUsername || undefined} aria-describedby={missingUsername ? "username-error" : undefined} />
              {missingUsername && <p id="username-error" className="text-destructive" role="alert">请输入用户名或手机号</p>}
            </div>}
            <div className="grid gap-2">
              <LoginField id="login-secret" label={secretLabel} icon="lock" name="secret" type={visible ? "text" : "password"}
                autoComplete={mode === "password" ? "current-password" : "off"} required className="pe-12 [&::-ms-reveal]:hidden"
                onChange={event => { if (mode === "token" ? event.target.value.trim() : event.target.value) setMissingSecret(false); }}
                aria-invalid={missingSecret || undefined} aria-describedby={missingSecret ? "secret-error" : undefined}
                action={<button type="button" aria-label={visibilityLabel} title={visibilityLabel} aria-controls="login-secret"
                  className="absolute end-1 top-1/2 grid size-10 -translate-y-1/2 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
                  onClick={() => setVisible(value => !value)}>
                  <LoginFieldIcon name={visible ? "eye-off" : "eye"} />
                </button>} />
              {missingSecret && <p id="secret-error" className="text-destructive" role="alert">请输入{secretLabel}</p>}
            </div>
          </fieldset>}
        </>}
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {(!session || !exitPending) && <Button aria-live="polite" disabled={busy || (!session && mode === "sms" && !sms.credentials)}>{loggingIn ? "正在登录…" : showLoginFields ? "登录" : "重新验证运营权限"}</Button>}
        {!showLoginFields && <Button type="button" variant="outline" disabled={busy} onClick={logout}>退出并切换账号</Button>}
        {showLoginFields && <p className="text-xs text-muted-foreground">刷新页面后需要重新登录。</p>}
      </form>
    </main>
    <footer className="login-caption px-4 pt-2 pb-4 text-xs text-muted-foreground sm:px-6 lg:py-6">
      芯宇宙 · Business Administration
    </footer>
  </LoginScene>;
}
