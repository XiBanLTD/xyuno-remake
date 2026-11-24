import { RouteAccess } from "@xinyuzhou/admin-ui/admin";
import { createContext, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode, type FormEvent } from "react";
import { useStore } from "zustand";
import { type Row } from "./api";
import { createAuthStore, type LoginMode } from "./auth-store";
import { SmsLoginFields, useSmsLogin } from "./sms-login";
import { LoginScene } from "./login-scene";
import { LoginFieldIcon } from "./login-field-icon";
import { LoginField } from "./login-field";
import { Button } from "@/components/ui/button";
import { ThemeSwitch } from "@/components/theme-switch";
import { demoMode } from "../demo/mode";

const legacy = !demoMode && import.meta.env.VITE_ADMIN_AUTH_MODE === "legacy";
const Context = createContext<{ token: string; profile: Row; loginMethod: string; setProfile: (value: Row) => void; logout: () => void; passwordSaved: () => void }>({ token: "", profile: {}, loginMethod: "", setProfile: () => {}, logout: () => {}, passwordSaved: () => {} });
export const useAdmin = () => useContext(Context);

export function AdminSession({ children, onAuthenticated }: { children: ReactNode; onAuthenticated?: () => void }) {
  const [auth] = useState(() => createAuthStore(legacy, onAuthenticated));
  const { phase, session, profile, loginMethod, error } = useStore(auth.store);
  const [mode, setMode] = useState<LoginMode>(legacy ? "token" : "password");
  const [notice, setNotice] = useState("");
  const [slide, setSlide] = useState(0);
  const [settling, setSettling] = useState(false);
  const slideComplete = slide === 100;
  useEffect(() => {
    setSettling(slideComplete);
    if (!slideComplete) return;
    const timer = window.setTimeout(() => setSettling(false), 650);
    return () => window.clearTimeout(timer);
  }, [slideComplete]);
  const [visible, setVisible] = useState(false);
  const [missingUsername, setMissingUsername] = useState(false);
  const [missingSecret, setMissingSecret] = useState(false);
  const busy = phase === "signing-in" || phase === "checking" || phase === "signing-out" || phase === "restoring" || phase === "initial";
  const showLoginFields = phase === "guest" || phase === "signing-in";
  const sms = useSmsLogin(mode === "sms" && showLoginFields);
  function changeMode(value: LoginMode) {
    if (value === mode || busy || sms.sending) return;
    setMode(value);
    setSlide(0);
    setVisible(false);
    setMissingUsername(false);
    setMissingSecret(false);
    auth.store.setState({ error: "" });
  }
  const secretLabel = mode === "token" ? "管理 Token" : "密码";
  const visibilityLabel = `${visible ? "隐藏" : "显示"}${secretLabel}`;
  useEffect(() => {
    void auth.restore();
    if (demoMode) return;
    try {
      localStorage.removeItem("xinyuzhou:operations-admin-session:v1");
    } catch {
      setNotice("浏览器限制了存储访问，请在浏览器设置中清除旧登录数据。");
    }
  }, [auth]);
  useEffect(() => {
    if (!session) return;
    const expired = () => auth.expire(session.token);
    function unauthorized(event: Event) { auth.expire((event as CustomEvent<string>).detail); }
    window.addEventListener("business-admin-unauthorized", unauthorized);
    const timeout = session.expires ? window.setTimeout(expired, Math.max(0, session.expires - Date.now())) : undefined;
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("business-admin-unauthorized", unauthorized);
    };
  }, [auth, session]);
  const actions = useMemo(() => {
    const token = session?.token ?? "";
    return {
      token,
      setProfile: (value: Row) => auth.setProfile(token, value),
      logout: () => auth.logout(token),
      passwordSaved: () => {
        if (auth.store.getState().session?.token !== token) return;
        auth.passwordSaved(token);
        setMode("password");
        setVisible(false);
        setNotice("密码已保存，请使用新密码重新登录。");
      },
    };
  }, [auth, session]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phase === "retry-restore" || phase === "retry-access") { await auth.retry(); return; }
    if (phase !== "guest" || (mode === "sms" && !sms.credentials)) return;
    setNotice("");
    const form = event.currentTarget;
    const fields = new FormData(form);
    const username = String(fields.get("username") ?? "").trim();
    const secret = String(fields.get("secret") ?? "");
    if (mode !== "sms") {
      const needsUsername = mode === "password" && !username;
      const needsSecret = !(mode === "token" ? secret.trim() : secret);
      setMissingUsername(needsUsername);
      setMissingSecret(needsSecret);
      if (needsUsername || needsSecret) {
        auth.store.setState({ error: "" });
        const field = form.elements.namedItem(needsUsername ? "username" : "secret");
        if (field instanceof HTMLInputElement) field.focus();
        return;
      }
    }
    if (mode === "password") {
      if (slide !== 100) {
        form.querySelector<HTMLInputElement>("#login-slide")?.focus();
        return;
      }
      setSlide(0);
    }
    const credentials = mode === "sms" ? sms.credentials! : mode === "token" ? { token: secret.trim() } : username.startsWith("+86") ? { phone: username, password: secret } : { username, password: secret };
    setVisible(false);
    await auth.login(mode, credentials);
  }
  const login = <LoginScene>
    <header className="login-brand px-4 pt-4 sm:px-6 sm:pt-6">
      <p className="text-xl font-semibold tracking-tight">XB · 芯伴</p>
      <div className="absolute end-4 top-3 z-10 sm:end-6 sm:top-5"><ThemeSwitch /></div>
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
                onChange={event => { setSlide(0); if (event.target.value.trim()) setMissingUsername(false); }}
                aria-invalid={missingUsername || undefined} aria-describedby={missingUsername ? "username-error" : undefined} />
              {missingUsername && <p id="username-error" className="text-destructive" role="alert">请输入用户名或手机号</p>}
            </div>}
            <div className="grid gap-2">
              <LoginField id="login-secret" label={secretLabel} icon="lock" name="secret" type={visible ? "text" : "password"}
                autoComplete={mode === "password" ? "current-password" : "off"} required className="pe-12 [&::-ms-reveal]:hidden"
                onChange={event => { setSlide(0); if (mode === "token" ? event.target.value.trim() : event.target.value) setMissingSecret(false); }}
                aria-invalid={missingSecret || undefined} aria-describedby={missingSecret ? "secret-error" : undefined}
                action={<button type="button" aria-label={visibilityLabel} title={visibilityLabel} aria-controls="login-secret"
                  className="absolute end-1 top-1/2 grid size-10 -translate-y-1/2 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
                  onClick={() => setVisible(value => !value)}>
                  <LoginFieldIcon name={visible ? "eye-off" : "eye"} />
                </button>} />
              {missingSecret && <p id="secret-error" className="text-destructive" role="alert">请输入{secretLabel}</p>}
            </div>
            {mode === "password" && <div className="login-confirm" data-complete={slideComplete} data-settling={slideComplete && settling}
              data-moved={slide > 0} style={{ "--slide": slide / 100 } as CSSProperties}>
              <span className="login-confirm-fill" aria-hidden="true"><span className="login-confirm-bar" /></span>
              <span className="login-confirm-label" aria-hidden="true">
                {slide === 100 ? <span className="flex items-center gap-1.5"><LoginFieldIcon name="check" className="login-confirm-check size-4" />验证通过</span> :
                  <span className="login-confirm-hint">向右滑动以确认<span className="login-confirm-chevrons">›››</span></span>}
              </span>
              <input id="login-slide" type="range" min={0} max={100} step="any" value={slide}
                aria-label="滑动确认登录" aria-valuetext={slide === 100 ? "已确认" : `${Math.round(slide)}%`}
                className="login-confirm-slider"
                onChange={event => setSlide(event.currentTarget.valueAsNumber)}
                onKeyDown={event => {
                  const next = { ArrowRight: slide + 10, ArrowUp: slide + 10, ArrowLeft: slide - 10, ArrowDown: slide - 10, Home: 0, End: 100 };
                  if (!Object.hasOwn(next, event.key)) return;
                  event.preventDefault();
                  setSlide(Math.max(0, Math.min(100, next[event.key as keyof typeof next])));
                }}
                onPointerUp={event => { if (event.currentTarget.valueAsNumber < 100) setSlide(0); }}
                onPointerCancel={() => setSlide(0)} />
            </div>}
          </fieldset>}
        </>}
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {(phase === "initial" || phase === "restoring") && <p role="status">正在恢复管理会话…</p>}
        {(showLoginFields || phase === "checking" || phase === "retry-access" || phase === "retry-restore") &&
          <Button aria-live="polite" disabled={busy || (showLoginFields && ((mode === "password" && slide !== 100) || (mode === "sms" && !sms.credentials)))}>
            {busy ? "正在登录…" : phase === "retry-restore" ? "核实当前会话" : phase === "retry-access" ? "重新验证运营权限" : "登录"}
          </Button>}
        {(phase === "retry-access" || phase === "retry-logout" || phase === "signing-out") &&
          <Button type="button" variant="outline" disabled={busy} onClick={actions.logout}>退出并切换账号</Button>}
        {showLoginFields && legacy && <p className="text-xs text-muted-foreground">旧版管理口令仅在当前页面有效，刷新后需重新登录。</p>}
      </form>
    </main>
    <footer className="login-caption px-4 pt-2 pb-4 text-xs text-muted-foreground sm:px-6 lg:py-6">
      芯宇宙 · Business Administration
    </footer>
  </LoginScene>;
  return <RouteAccess allowed={phase === "active"} fallback={login}>
    <Context.Provider value={{ ...actions, profile, loginMethod }}><div key={actions.token}>{children}</div></Context.Provider>
  </RouteAccess>;
}
