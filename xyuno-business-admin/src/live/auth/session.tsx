import { defaultAdminTarget, adminTargets, useAdminTarget, selectAdminTarget, getTargetEpoch, type AdminTarget } from "../infra/target";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { RouteAccess } from "@xinyuzhou/admin-ui/admin";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type FormEvent } from "react";
import { useStore } from "zustand";
import { toast } from "sonner";
import { type Row } from "../infra/api";
import { createAuthStore, type LoginMode } from "./auth-store";
import { SmsLoginFields, useSmsLogin } from "./sms-login";
import { LoginScene, type LoginStage } from "./login-scene";
import { LoginFieldIcon } from "./login-field-icon";
import { LoginField } from "./login-field";
import { Button } from "@/components/ui/button";
import { ThemeSwitch } from "@/components/theme-switch";
import { demoMode } from "../../demo/mode";
import { SessionRecovery } from "./session-recovery";

const handoffMs = 1900;
const animateHandoff = () => window.matchMedia("(prefers-reduced-motion: no-preference) and (min-width: 64rem)").matches;
const configuredLegacy = !demoMode && import.meta.env.VITE_ADMIN_AUTH_MODE === "legacy";
const Context = createContext<{ target: AdminTarget; token: string; profile: Row; loginMethod: string; setProfile: (value: Row) => void; logout: () => void; passwordSaved: () => void }>({ target: defaultAdminTarget, token: "", profile: {}, loginMethod: "", setProfile: () => {}, logout: () => {}, passwordSaved: () => {} });
export const useAdmin = () => useContext(Context);

export function AdminSession(props: { children: ReactNode; onAuthenticated?: () => void }) {
  const target = useAdminTarget();
  return <TargetSession key={target.id} {...props} target={target} />;
}
function TargetSession({ children, onAuthenticated, target }: { children: ReactNode; onAuthenticated?: () => void; target: AdminTarget }) {
  const legacy = target.version === "v0" || configuredLegacy;
  const [auth] = useState(() => createAuthStore(legacy, onAuthenticated, target));
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; queueMicrotask(() => { if (!mounted.current) auth.dispose(); }); };
  }, [auth]);
  const { entry, phase, session, profile, loginMethod, error, accessFailure } = useStore(auth.store);
  useEffect(() => {
    if (phase === "guest" && error) toast.error(error, { id: "business-login-error" });
    else toast.dismiss("business-login-error");
  }, [phase, error]);
  useEffect(() => {
    if (error && (phase === "retry-restore" || phase === "retry-access" || phase === "retry-logout")) {
      const message = phase === "retry-logout" ? "退出结果尚未确认，请重试退出。"
        : phase === "retry-restore" && entry === "login" ? "登录结果尚未确认，请核实当前会话。"
        : accessFailure === "permission" ? "请确认当前账号的运营权限。" : "连接尚未恢复，可稍后重试。";
      toast.error(message, { id: "business-session-recovery" });
    } else toast.dismiss("business-session-recovery");
  }, [entry, phase, error, accessFailure]);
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
  // An unfinished drag eases the thumb back to the start. The native thumb cannot be transitioned
  // in CSS, so the value itself is animated and the bar follows it frame by frame.
  const slider = useRef<HTMLInputElement>(null);
  const returnFrame = useRef(0);
  const [returning, setReturning] = useState(false);
  function stopReturn() {
    cancelAnimationFrame(returnFrame.current);
    setReturning(false);
  }
  function releaseSlide() {
    const from = slider.current?.valueAsNumber ?? 0;
    if (from <= 0 || from >= 100) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setSlide(0); return; }
    const start = performance.now();
    const duration = 180 + from * 2.2;
    setReturning(true);
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      setSlide(from * (1 - progress) ** 3);
      if (progress < 1) returnFrame.current = requestAnimationFrame(step);
      else setReturning(false);
    };
    returnFrame.current = requestAnimationFrame(step);
  }
  useEffect(() => () => cancelAnimationFrame(returnFrame.current), []);
  const [visible, setVisible] = useState(false);
  const [missingUsername, setMissingUsername] = useState(false);
  const [missingSecret, setMissingSecret] = useState(false);
  const busy = phase === "signing-in" || phase === "checking" || phase === "signing-out" || phase === "restoring" || phase === "initial";
  const showLoginFields = phase === "guest" || phase === "signing-in";
  const sms = useSmsLogin(mode === "sms" && showLoginFields);
  // After a fresh login the confirmed session is shown flowing into the chip before the app opens.
  // Restored sessions, narrow screens and reduced motion go straight in.
  const [landed, setLanded] = useState<string>();
  const handoff = phase === "active" && entry === "login" && !!session && landed !== session.token && animateHandoff();
  useEffect(() => {
    if (!handoff || !session) return;
    const timer = window.setTimeout(() => setLanded(session.token), handoffMs);
    return () => window.clearTimeout(timer);
  }, [handoff, session]);
  const stage: LoginStage | undefined = handoff ? "handoff" : entry === "login" && (phase === "signing-in" || phase === "checking") ? "sending" : undefined;
  // Keep the filled card in place while the login is in flight so the bridge still lands on its rows.
  const fieldsVisible = showLoginFields || stage !== undefined;
  const locked = busy || handoff;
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
    function unauthorized(event: Event) {
      const detail = (event as CustomEvent<string | { token: string; targetId: string; epoch: number }>).detail;
      if (typeof detail === "string") { if (target.version === "v1") auth.expire(detail); }
      else if (detail.targetId === target.id && detail.epoch === getTargetEpoch()) auth.expire(detail.token);
    }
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
  const feedback = <>
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {(phase === "initial" || phase === "restoring" || (phase === "checking" && entry === "restore")) && <DeferredLoading><p role="status">正在恢复管理会话…</p></DeferredLoading>}
    {(showLoginFields || stage || phase === "retry-access" || phase === "retry-restore") &&
      <Button aria-live="polite" data-bridge="submit" disabled={!target.configured || locked || (showLoginFields && ((mode === "password" && slide !== 100) || (mode === "sms" && !sms.credentials)))}>
        {handoff ? "登录成功，正在进入…" : busy ? "正在登录…" : phase === "retry-restore" ? "核实当前会话" : phase === "retry-access" ? (accessFailure === "permission" ? "重新验证运营权限" : "重试连接") : "登录"}
      </Button>}
    {(phase === "retry-access" || phase === "retry-logout" || phase === "signing-out") &&
      <Button type="button" variant="outline" disabled={busy} onClick={actions.logout}>退出并切换账号</Button>}
  </>;
  const recovery = (phase === "initial" || phase === "restoring" || phase === "checking" || phase === "retry-access" || phase === "retry-restore" || phase === "retry-logout" || phase === "signing-out") &&
    <SessionRecovery phase={phase} permissionDenied={accessFailure === "permission"} hasSession={!!session}
      onRetry={() => { void auth.retry(); }} onLogout={actions.logout} />;
  const login = <LoginScene stage={stage}>
    <header className="login-brand px-4 pt-4 sm:px-6 sm:pt-6">
      <p className="text-xl font-semibold tracking-tight">XB · 芯伴</p>
      <div className="absolute end-4 top-3 z-10 sm:end-6 sm:top-5"><ThemeSwitch /></div>
    </header>
    <main className="login-panel flex justify-center px-4 py-4 sm:px-6 lg:px-8 lg:py-10">
      <form noValidate className="grid w-full max-w-md gap-5 rounded-3xl border border-foreground/10 bg-card/85 p-6 shadow-xl shadow-foreground/5 supports-[backdrop-filter]:bg-card/60 supports-[backdrop-filter]:backdrop-blur-xl sm:p-9" onSubmit={submit}>
        <div role="group" aria-label="管理版本" className="flex justify-end gap-1">
          {adminTargets.map(item => <Button key={item.id} type="button" size="sm" variant={item.id === target.id ? "default" : "outline"}
            aria-pressed={item.id === target.id} disabled={adminTargets.length === 1 || locked || sms.sending || sms.unresolved || !["guest"].includes(phase)} onClick={() => selectAdminTarget(item)}>{item.label}</Button>)}
        </div>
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
        {!target.configured && <p role="status" className="text-sm text-muted-foreground">{target.label} 尚未配置本地管理服务。</p>}
        {fieldsVisible && <>
          {demoMode && <div className="rounded-md border bg-muted/40 p-3 text-xs leading-6">
            <strong className="block">本机业务管理演示</strong>
            {mode === "password" ? "用户名 demo · 密码 DemoAdmin123!" :
              mode === "token" ? "演示 Token：demo-root-token" : "手机号 13900000000 · 本机演示验证码 246810"}
          </div>}
          {!legacy && <div role="group" aria-label="登录方式" className="grid grid-cols-3 border-b border-border">
            {([["password", "密码登录"], ["sms", "手机号验证码"], ["token", "Token 登录"]] as const).map(([value, label]) =>
              <button key={value} type="button" disabled={locked || sms.sending} aria-pressed={mode === value}
                className="relative cursor-pointer py-3 text-center text-sm text-muted-foreground hover:text-foreground focus-visible:outline-ring aria-pressed:font-semibold aria-pressed:text-primary aria-pressed:after:absolute aria-pressed:after:inset-x-3 aria-pressed:after:-bottom-px aria-pressed:after:h-0.5 aria-pressed:after:rounded-full aria-pressed:after:bg-primary disabled:cursor-default"
                onClick={() => changeMode(value)}>{label}</button>)}
          </div>}
          {mode === "sms" ? <SmsLoginFields sms={sms} busy={locked} /> :
          <fieldset key={mode} disabled={locked} className="grid gap-4 text-sm">
            {mode === "password" && <div className="grid gap-2">
              <LoginField id="login-username" label="用户名或手机号" icon="user" name="username" autoComplete="username" required data-bridge="account"
                onChange={event => { setSlide(0); if (event.target.value.trim()) setMissingUsername(false); }}
                aria-invalid={missingUsername || undefined} aria-describedby={missingUsername ? "username-error" : undefined} />
              {missingUsername && <p id="username-error" className="text-destructive" role="alert">请输入用户名或手机号</p>}
            </div>}
            <div className="grid gap-2">
              <LoginField id="login-secret" label={secretLabel} icon="lock" name="secret" data-bridge="secret" type={visible ? "text" : "password"}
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
            {mode === "password" && <div className="login-confirm" data-bridge="verify" data-complete={slideComplete} data-settling={slideComplete && settling}
              data-moved={slide > 0} data-returning={returning} style={{ "--slide": slide / 100 } as CSSProperties}>
              <span className="login-confirm-fill" aria-hidden="true"><span className="login-confirm-bar" /></span>
              <span className="login-confirm-label" aria-hidden="true">
                {slide === 100 ? <span className="flex items-center gap-1.5"><LoginFieldIcon name="check" className="login-confirm-check size-4" />验证通过</span> :
                  <span className="login-confirm-hint">向右滑动以确认<span className="login-confirm-chevrons">›››</span></span>}
              </span>
              <input ref={slider} id="login-slide" type="range" min={0} max={100} step="any" value={slide}
                aria-label="滑动确认登录" aria-valuetext={slide === 100 ? "已确认" : `${Math.round(slide)}%`}
                className="login-confirm-slider"
                onChange={event => setSlide(event.currentTarget.valueAsNumber)}
                onKeyDown={event => {
                  stopReturn();
                  const next = { ArrowRight: slide + 10, ArrowUp: slide + 10, ArrowLeft: slide - 10, ArrowDown: slide - 10, Home: 0, End: 100 };
                  if (!Object.hasOwn(next, event.key)) return;
                  event.preventDefault();
                  setSlide(Math.max(0, Math.min(100, next[event.key as keyof typeof next])));
                }}
                onPointerDown={() => {
                  stopReturn();
                  // Listen on window so releasing outside the track still springs back.
                  const done = new AbortController();
                  const release = () => { done.abort(); releaseSlide(); };
                  window.addEventListener("pointerup", release, { signal: done.signal });
                  window.addEventListener("pointercancel", release, { signal: done.signal });
                }} />
            </div>}
          </fieldset>}
        </>}
        {feedback}
        {showLoginFields && legacy && <p className="text-xs text-muted-foreground">旧版管理口令仅在当前页面有效，刷新后需重新登录。</p>}
      </form>
    </main>
    <footer className="login-caption px-4 pt-2 pb-4 text-xs text-muted-foreground sm:px-6 lg:py-6">
      芯宇宙 · Business Administration
    </footer>
  </LoginScene>;
  return <RouteAccess allowed={phase === "active" && !handoff} fallback={entry === "restore" && phase !== "guest" ? recovery : login}>
    <Context.Provider value={{ ...actions, target, profile, loginMethod }}><div key={target.id + actions.token}>{children}</div></Context.Provider>
  </RouteAccess>;
}
