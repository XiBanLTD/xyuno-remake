import { useEffect, useState } from "react";
import { SelectControl } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, rows, str, type Row } from "../../infra/api";
import { authRequest } from "../../auth/admin-auth";
import { display } from "../../shared/display";
import { accountsRequest } from "./admin-accounts-api";

type Operation = "profile" | "setup" | "revoke";
const confirmCopy: Record<Exclude<Operation, "profile">, string> = {
  setup: "确认签发新的密码设置凭据？此前未兑换的凭据仍按原有效期处理。",
  revoke: "确认撤销该账号的全部管理会话？对方需要重新登录。",
};
const methodNames: Record<string, string> = { password: "密码", token: "Token", sms: "短信" };

/**
 * Existing admin-users operations: rename, one-time password setup and revoking all sessions.
 * Server rules stay authoritative (recent verification, revision, superadmin protection); an unconfirmed
 * write is reconciled by reading the account again, never by sending a new request.
 */
export function AdminAccountActions({ token, user, actorId, onChanged, onState }: {
  token: string; user: Row; actorId: string; onChanged: () => void;
  onState: (state: { dirty: boolean; busy: boolean }) => void;
}) {
  const id = str(user.id), path = "/" + encodeURIComponent(id);
  const [account, setAccount] = useState(user);
  const [username, setUsername] = useState(str(user.username));
  const [sessions, setSessions] = useState<Row[]>([]);
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [reload, setReload] = useState(0);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [issued, setIssued] = useState<Row>();
  const [uncertain, setUncertain] = useState<Operation>(), [setupRequest, setSetupRequest] = useState("");
  const [confirm, setConfirm] = useState<Exclude<Operation, "profile">>();
  const [verify, setVerify] = useState(false), [method, setMethod] = useState<"password" | "token">("password"), [credential, setCredential] = useState("");
  const normalized = username.trim().toLowerCase(), dirty = normalized !== str(account.username);
  const protectedAccount = account.role === "superadmin" && id !== actorId;
  const rootSetup = id === "root" && !account.username;
  useEffect(() => { onState({ dirty: dirty || !!credential, busy: busy || !!uncertain }); }, [dirty, credential, busy, uncertain]);
  useEffect(() => {
    const control = new AbortController();
    setReady(false);
    Promise.all([accountsRequest(token, path, undefined, control.signal), accountsRequest(token, path + "/sessions", undefined, control.signal)])
      .then(([details, records]) => {
        if (control.signal.aborted) return;
        setAccount(details); setUsername(str(details.username)); setSessions(rows(records.items)); setReady(true);
      }, (cause: Error) => { if (!control.signal.aborted) setError(cause.message); });
    return () => control.abort();
  }, [token, path, reload]);

  async function run(action: Operation) {
    setBusy(true); setError(""); setNotice(""); setIssued(undefined); setConfirm(undefined);
    try {
      if (action === "profile") await accountsRequest(token, path, { username: normalized, revision: account.revision }, undefined, "PATCH");
      if (action === "setup") {
        const requestId = crypto.randomUUID();
        setSetupRequest(requestId);
        setIssued(await accountsRequest(token, path + "/password-setup", { request_id: requestId, revision: account.revision }));
      }
      if (action === "revoke") await accountsRequest(token, path + "/sessions/revoke-all", {});
      setNotice(action === "profile" ? "用户名已保存。" : action === "revoke" ? "全部会话已撤销。" : "已签发一次性密码设置凭据。");
      setReload(value => value + 1); onChanged();
    } catch (cause) {
      const failure = cause as ApiError;
      if (failure.status === 403 && failure.code === "reauth_required") { setVerify(true); setError("请先重新验证身份，再重试此操作。"); }
      else setError(failure.message);
      if (failure.uncertain) setUncertain(action);
      if (failure.status === 409) setReload(value => value + 1);
    } finally { setBusy(false); }
  }
  async function reconcile() {
    setBusy(true); setError("");
    try {
      const [details, records] = await Promise.all([accountsRequest(token, path), accountsRequest(token, path + "/sessions")]);
      setAccount(details); setUsername(str(details.username)); setSessions(rows(records.items)); setReady(true);
      if (uncertain === "setup") {
        try {
          const status = await accountsRequest(token, path + "/password-setup/" + encodeURIComponent(setupRequest));
          setNotice(status.consumed === true ? "该凭据已被兑换。" : "该凭据已签发，但明文无法再次显示；如需交付请重新签发。");
        } catch (cause) {
          if (!(cause instanceof ApiError) || cause.status !== 404) throw cause;
          setNotice("未查到该次签发记录，可以重新签发。");
        }
      } else setNotice("已读取最新资料与会话，请核对后再决定是否重试。");
      setUncertain(undefined);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function reauthenticate() {
    setBusy(true); setError("");
    try {
      await authRequest("reauth", "POST", token, { [method]: credential });
      setCredential(""); setVerify(false); setNotice("已重新验证身份，可继续操作。");
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  return <section aria-label="账号操作" className="grid gap-3 border-t pt-3 text-sm">
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {uncertain && <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 p-3">
      <p className="min-w-0 flex-1">操作结果未确认。请先读取最新资料核实，不要直接重复提交。</p>
      <Button size="sm" disabled={busy} onClick={() => void reconcile()}>核实操作结果</Button>
    </div>}
    {protectedAccount && <p className="text-muted-foreground">其他超级管理员的账号只能由本人维护。</p>}
    {rootSetup && <p className="text-muted-foreground">受保护账号须先通过受控初始化命令开通用户名，再由本人维护。</p>}
    {/* Disabling a dealer login also stops that dealer's synchronisation rights; it stays on the original service-admin action. */}
    {account.role === "dealer" && <p className="text-muted-foreground">账号{account.disabled === true ? "已停用" : "正常"}。停用或启用请在服务管理端「租户与访问 › 代理商与权益」中操作，会同时影响该代理商的同步权限。</p>}
    <fieldset className="grid gap-3" disabled={!ready || busy || !!uncertain || protectedAccount}>
      <label className="admin-form-field"><span className="font-medium">登录用户名</span><span className="admin-form-control flex gap-2">
        <Input value={username} onChange={event => setUsername(event.target.value)} />
        <Button type="button" size="sm" disabled={rootSetup || !dirty || !normalized} onClick={() => void run("profile")}>保存</Button>
      </span></label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={dirty || !account.username || account.disabled === true}
          title={!account.username ? "需先设置用户名" : account.disabled ? "账号已停用" : undefined} onClick={() => setConfirm("setup")}>签发密码设置凭据</Button>
        <Button type="button" variant="outline" size="sm" disabled={dirty} onClick={() => setConfirm("revoke")}>撤销全部会话</Button>
        <Button type="button" variant="ghost" size="sm" aria-expanded={verify} onClick={() => setVerify(value => !value)}>重新验证身份</Button>
      </div>
      {confirm && <div role="group" aria-label="确认操作" className="grid gap-2 rounded-md border p-3">
        <p>{confirmCopy[confirm]}</p>
        <div className="flex gap-2"><Button type="button" size="sm" onClick={() => void run(confirm)}>确认</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setConfirm(undefined)}>返回</Button></div>
      </div>}
      {verify && <div className="grid gap-2 rounded-md border p-3">
        <p>敏感操作需要最近五分钟内验证过的管理会话。</p>
        <SelectControl aria-label="身份验证方式" value={method} onValueChange={value => { setMethod(value as "password" | "token"); setCredential(""); }}>
          <option value="password">当前密码</option><option value="token">管理 Token</option>
        </SelectControl>
        <Input aria-label="当前身份凭据" type="password" autoComplete="off" value={credential} onChange={event => setCredential(event.target.value)} />
        <Button type="button" size="sm" disabled={!credential} onClick={() => void reauthenticate()}>验证身份</Button>
      </div>}
    </fieldset>
    {issued && <div className="grid gap-1 rounded-md border p-3">
      <p>请将一次性凭据交给账号使用者，有效期至 {display(issued.expires_at, "expires_at")}。关闭后无法再次查看。</p>
      <code className="select-all break-all rounded bg-muted px-2 py-1">{str(issued.setup_token)}</code>
    </div>}
    <h3 className="font-medium">会话记录</h3>
    {!ready && !error && <p role="status" className="text-muted-foreground">正在读取会话…</p>}
    {ready && !sessions.length && <p className="text-muted-foreground">暂无会话。</p>}
    {sessions.length > 0 && <ul className="grid gap-1">{sessions.map(session => <li key={str(session.id)}>
      {methodNames[str(session.login_method)] || "其他方式"} · {display(session.created_at, "created_at")} · {session.revoked_at ? "已撤销" : "到期 " + display(session.expires_at, "expires_at")}
    </li>)}</ul>}
  </section>;
}
