import { Checkbox } from '@/components/ui/checkbox'
import { useState, type FormEvent } from "react";
import { authPublic, legacyAuth, useSession } from "@/api/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/api/client";

type Mode = "password" | "token" | "setup";
export function Login() {
  const { login, startPreview, pendingAdmission, retryAdmission, logout } =
    useSession();
  const [mode, setMode] = useState<Mode>(legacyAuth ? "token" : "password");
  const [username, setUsername] = useState(""),
    [secret, setSecret] = useState(""),
    [setupToken, setSetupToken] = useState("");
  const [visible, setVisible] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [showValidation, setShowValidation] = useState(false);
  const secretLabel = mode === "token" ? "管理 Token" : mode === "setup" ? "新密码" : "密码";
  const missingUsername = mode === "password" && !username.trim();
  const missingSetupToken = mode === "setup" && !setupToken.trim();
  const missingSecret = !(mode === "token" ? secret.trim() : secret);

  function select(next: Mode) {
    setShowValidation(false);
    setMode(next);
    setSecret("");
    setSetupToken("");
    setVisible(false);
    setError("");
    setNotice("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    const firstMissing = missingUsername ? "username" : missingSetupToken ? "setupToken" : missingSecret ? "secret" : undefined;
    if (firstMissing) {
      setShowValidation(true);
      const field = event.currentTarget.elements.namedItem(firstMissing);
      if (field instanceof HTMLInputElement) field.focus();
      return;
    }
    setShowValidation(false);
    setBusy(true);
    try {
      if (mode === "setup") {
        await authPublic.request("/admin-auth/password/setup", {
          setup_token: setupToken.trim(),
          password: secret,
        });
        select("password");
        setNotice("密码已设置，请使用用户名和新密码登录。");
      } else
        await login(
          mode === "token"
            ? { token: secret.trim() }
            : { username: username.trim(), password: secret },
        );
    } catch (cause) {
      if (mode !== "setup") setSecret("");
      setError(
        cause instanceof ApiError && cause.status === 403
          ? "403 · 当前账号无权访问服务控制台，请使用其他账号。"
          : (cause as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  async function recover(switchAccount: boolean) {
    setBusy(true);
    setError("");
    try {
      if (switchAccount) {
        await logout();
        select(legacyAuth ? "token" : "password");
      } else await retryAdmission();
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 403
          ? "403 · 当前账号无权访问服务控制台。"
          : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  if (pendingAdmission)
    return (
      <main className="grid min-h-svh place-items-center p-5">
        <section className="grid w-full max-w-sm gap-4">
          <h1 className="text-2xl font-semibold">服务控制台访问验证</h1>
          <p role="status">
            {busy
              ? "正在验证管理身份…"
              : error || "请核实当前管理身份的服务控制台访问权限。"}
          </p>
          <Button disabled={busy} onClick={() => void recover(false)}>
            重新验证访问权限
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void recover(true)}
          >
            退出并切换账号
          </Button>
        </section>
      </main>
    );
  return (
    <div className="grid min-h-svh lg:grid-cols-2">
      <aside className="hidden flex-col justify-between border-r bg-accent p-12 text-foreground lg:flex">
        <div className="flex items-center gap-3 text-xl font-semibold tracking-tight">
          <img src={`${import.meta.env.BASE_URL}brand/starcore.svg`} alt="" width="32" height="32" className="size-9 shrink-0" />
          XYUNO
          <span className="text-sm font-normal text-muted-foreground">
            服务控制台
          </span>
        </div>
        <div>
          <h2 className="max-w-lg text-5xl font-semibold leading-tight tracking-tight">
            让每一份配置，
            <br />
            都有清晰的归属。
          </h2>
          <p className="mt-6 max-w-md leading-8 text-muted-foreground">
            在同一个工作空间管理代理商、应用与访问凭据，查看资源状态，追踪每一次变更。
          </p>
        </div>
        <p className="text-xs text-muted-foreground">芯宇宙 · Service Administration</p>
      </aside>
      <main className="grid place-items-center px-6 py-8">
        <form
          noValidate
          onSubmit={submit}
          className="w-full max-w-sm space-y-5"
        >
          <header>
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <img src={`${import.meta.env.BASE_URL}brand/starcore.svg`} alt="" width="32" height="32" className="size-7 shrink-0 lg:hidden" />
              XYUNO 服务控制台
            </p>
            <h1 className="mt-2 text-2xl font-semibold">
              {mode === "setup" ? "设置管理员密码" : "管理员登录"}
            </h1>
          </header>
          {!legacyAuth && (
            <div className="flex gap-2">
              {(["password", "token"] as const).map((value) => (
                <Button
                  type="button"
                  key={value}
                  disabled={busy}
                  variant={mode === value ? "default" : "outline"}
                  aria-pressed={mode === value}
                  onClick={() => select(value)}
                >
                  {value === "password" ? "账号登录" : "Token 登录"}
                </Button>
              ))}
            </div>
          )}
          <fieldset disabled={busy} className="space-y-4">
            {mode === "password" && (
              <>
                <p className="text-sm text-muted-foreground">
                  用户名密码登录 · 手机验证码暂未开放
                </p>
                <div className="grid gap-2 text-sm">
                  <label htmlFor="login-username">用户名</label>
                  <Input
                    id="login-username"
                    required
                    name="username"
                    aria-invalid={showValidation && missingUsername || undefined}
                    aria-describedby={showValidation && missingUsername ? "username-error" : undefined}
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                  {showValidation && missingUsername && (
                    <p id="username-error" className="text-sm text-destructive" role="alert">请输入用户名</p>
                  )}
                </div>
              </>
            )}
            {mode === "setup" && (
              <div className="grid gap-2 text-sm">
                <label htmlFor="login-setupToken">一次性设置凭据</label>
                <Input
                  id="login-setupToken"
                  required
                  name="setupToken"
                  aria-invalid={showValidation && missingSetupToken || undefined}
                  aria-describedby={showValidation && missingSetupToken ? "setupToken-error" : undefined}
                  type="password"
                  autoComplete="off"
                  value={setupToken}
                  onChange={(e) => setSetupToken(e.target.value)}
                />
                {showValidation && missingSetupToken && (
                  <p id="setupToken-error" className="text-sm text-destructive" role="alert">请输入一次性设置凭据</p>
                )}
              </div>
            )}
            <div className="grid gap-2 text-sm">
              <label htmlFor="login-secret">{secretLabel}</label>
              <Input
                id="login-secret"
                required
                name="secret"
                aria-invalid={showValidation && missingSecret || undefined}
                aria-describedby={showValidation && missingSecret ? "secret-error" : undefined}
                type={visible ? "text" : "password"}
                autoComplete={
                  mode === "password"
                    ? "current-password"
                    : mode === "setup"
                      ? "new-password"
                      : "off"
                }
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
              {showValidation && missingSecret && (
                <p id="secret-error" className="text-sm text-destructive" role="alert">请输入{secretLabel}</p>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox

                checked={visible}
                onCheckedChange={(e) => setVisible((e === true))}
              />
              显示{mode === "token" ? " Token" : "密码"}
            </label>
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          <Button className="w-full" disabled={busy}>
            {busy ? "正在提交…" : mode === "setup" ? "设置密码" : "登录控制台"}
          </Button>
          {mode === "password" && (
            <Button
              type="button"
              variant="link"
              disabled={busy}
              onClick={() => select("setup")}
            >
              使用一次性凭据设置密码
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            会话仅保存在当前页面，刷新后需重新登录。
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={startPreview}
          >
            只读预览页面布局
          </Button>
        </form>
      </main>
    </div>
  );
}
