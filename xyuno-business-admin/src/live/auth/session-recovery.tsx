import { ThemeSwitch } from "@/components/theme-switch";
import { Icon } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import "./session-recovery.css";

type RecoveryPhase = "initial" | "restoring" | "checking" | "retry-restore" | "retry-access" | "signing-out" | "retry-logout";

export function SessionRecovery({ phase, permissionDenied, hasSession, onRetry, onLogout }: {
  phase: RecoveryPhase;
  permissionDenied: boolean;
  hasSession: boolean;
  onRetry: () => void;
  onLogout: () => void;
}) {
  const busy = phase === "initial" || phase === "restoring" || phase === "checking" || phase === "signing-out";
  const logout = phase === "retry-logout" || phase === "signing-out";
  const title = logout ? "确认退出当前会话" : permissionDenied ? "运营权限待确认"
    : busy ? "正在恢复管理会话" : phase === "retry-restore" ? "管理会话等待恢复" : "暂时无法连接管理服务";
  const description = logout ? "退出结果尚未确认。请完成退出后，再切换到其他账号。"
    : permissionDenied ? "当前账号尚未通过运营权限验证。你可以重新验证，或切换其他账号。"
    : "当前会话尚未完成验证。验证通过后将返回当前页面，你也可以稍后再试。";
  const retryLabel = logout ? "重试退出" : phase === "retry-restore" || phase === "initial" || phase === "restoring"
    ? "核实当前会话" : permissionDenied ? "重新验证运营权限" : "重试连接";

  return <div className="session-recovery">
    <header className="session-recovery-header">
      <div className="flex items-center gap-3">
        <img src={`${import.meta.env.BASE_URL}brand/starcore.svg`} alt="" width="28" height="28" />
        <span className="text-base font-semibold tracking-tight">芯宇宙<span className="session-recovery-brand-divider" />业务管理台</span>
      </div>
      <ThemeSwitch />
    </header>
    <main aria-label="恢复管理会话" className="session-recovery-main">
      <section className="session-recovery-content" aria-labelledby="session-recovery-title" aria-busy={busy}>
        <div className="session-recovery-anchor" aria-hidden="true" data-busy={busy}>
          <svg className="session-recovery-orbit" viewBox="0 0 72 72" fill="none">
            <circle className="session-recovery-track" cx="36" cy="36" r="32" />
            <circle className="session-recovery-arc" cx="36" cy="36" r="32" pathLength="100" strokeDasharray="24 76" strokeLinecap="round" />
          </svg>
          <span className="session-recovery-symbol"><Icon name="network-node" /></span>
        </div>
        <p className="session-recovery-eyebrow">{logout ? "会话管理" : "连接与会话"}</p>
        <h1 id="session-recovery-title">{title}</h1>
        <p className="session-recovery-description">{description}</p>
        <div className="session-recovery-actions">
          <Button type="button" size="lg" disabled={busy} onClick={logout ? onLogout : onRetry}>
            <span className="session-recovery-retry-icon" data-busy={busy}><Icon name="refresh" /></span>
            {busy ? logout ? "正在退出…" : "正在验证会话…" : retryLabel}
          </Button>
          {!logout && hasSession && <Button type="button" variant="outline" size="lg" disabled={busy}
            onClick={onLogout}>退出并切换账号</Button>}
        </div>
        <div className="session-recovery-footnote" role="status" aria-live="polite">
          <span className="session-recovery-status-dot" aria-hidden="true" />
          {busy ? logout ? "正在确认退出状态" : "正在建立安全连接" : "等待你的下一步操作"}
        </div>
      </section>
    </main>
    <footer className="session-recovery-footer">芯宇宙 · Business Administration</footer>
  </div>;
}
