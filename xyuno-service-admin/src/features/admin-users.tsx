import { StatusBadge } from "@/components/shared/status-badge";
import { ListPagination } from "@/components/shared/list-pagination";
import { ListToolbar } from "@/components/shared/list-layout";
import { ListPage, DataTable, useTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { legacyAuth, useSession } from "@/api/session";
import { AdminClient, ApiError } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GuardedDialog } from "@/components/shared/dialog";
import { displayChinaTime } from "@/lib/utils";

type Account = {
  id: string;
  name: string;
  role: string;
  disabled: boolean;
  username: string | null;
  revision: number;
  password_enabled: boolean;
  token_enabled: boolean;
  last_login_at: string | null;
  phone_masked: string | null;
};
type SessionRow = {
  id: string;
  login_method: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
};
type Results = { items: Account[]; total?: number; next_cursor: string | null };
const methodLabel = (method: string) =>
  method === "password" ? "用户名密码" : "Token";

export function AdminUsers() {
  const { platform, preview, bootstrap } = useSession();
  const [query, setQuery] = useState(""),
    [status, setStatus] = useState(""),
    [cursors, setCursors] = useState([""]),
    [pageSize, setPageSize] = useState(30);
  const cursor = cursors[cursors.length - 1];
  const [results, setResults] = useState<Results | null>(null),
    [selected, setSelected] = useState<Account | null>(null);
  const [refresh, setRefresh] = useState(0),
    [error, setError] = useState("");
  useEffect(() => {
    setResults(null);
    setError("");
    if (!platform || legacyAuth) return;
    const ctl = new AbortController();
    const params = new URLSearchParams({ limit: String(pageSize) });
    if (query.trim()) params.set("q", query.trim());
    if (status) params.set("status", status);
    if (cursor) params.set("cursor", cursor);
    void platform
      .request<Results>("/admin-users?" + params, undefined, ctl.signal)
      .then((r) => {
        if (!ctl.signal.aborted) setResults(r);
      })
      .catch((e: Error) => {
        if (!ctl.signal.aborted) setError(e.message);
      });
    return () => ctl.abort();
  }, [platform, query, status, cursor, refresh, pageSize]);
  const enabled = !preview && !legacyAuth;
  const columns: DataColumn<Account>[] = [
    { id: "id", header: "账号 ID", cell: a => a.id || "—" },
    { id: "name", header: "名称", cell: a => a.name || "—" },
    { id: "username", header: "用户名", cell: a => a.username || "—" },
    { id: "phone", header: "手机号", cell: a => a.phone_masked || "—" },
    { id: "role", header: "角色", cell: a => a.role === "superadmin" ? "超级管理员" : "代理商" },
    { id: "status", header: "状态", cell: a => <StatusBadge value={a.disabled ? "已停用" : "已启用"} inTable /> },
    { id: "login", header: "登录方式", cell: a => [a.token_enabled && "Token", a.password_enabled && "密码"].filter(Boolean).join("、") || "—" },
    { id: "last_login", header: "最近登录", cell: a => a.last_login_at ? displayChinaTime(a.last_login_at) : "—" },
    { id: "actions", header: "操作", fixed: true, cell: a => <Button size="sm" variant="outline" onClick={() => setSelected(a)}>详情与安全</Button> },
  ];
  const columnPrefs = useTableColumns("service", "admin-users", columns);
  return (
    <section className="grid min-w-0 gap-5">
      <ListPage description="查看平台账号的登录方式、最近登录和管理会话。"
        actions={enabled && <Button variant="outline" asChild><Link to="/$module" params={{ module: "dealers" }}>代理商与权益</Link></Button>}
        filters={enabled && <ListToolbar editor={columnPrefs.editor} refresh={<Button variant="outline" disabled={!results && !error} onClick={() => setRefresh(v => v + 1)}>刷新</Button>}>
            <Input
              className="max-w-sm"
              aria-label="搜索管理员"
              value={query}
              placeholder="搜索账号 ID、用户名或名称"
              onChange={(e) => {
                setQuery(e.target.value);
                setCursors([""]);
              }}
            />
            <select
              aria-label="账号状态"
              className="rounded-md border bg-background p-2 text-sm"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setCursors([""]);
              }}
            >
              <option value="">全部状态</option>
              <option value="enabled">已启用</option>
              <option value="disabled">已停用</option>
            </select>
          </ListToolbar>}
        pagination={enabled && <ListPagination page={cursors.length} pageSize={pageSize} total={results?.total}
            busy={!results} hasNext={!!results?.next_cursor}
            onPageSize={size => { setPageSize(size); setCursors([""]); }}
            first={() => setCursors([""])} previous={() => setCursors(history => history.slice(0, -1))}
            next={() => { if (results?.next_cursor) setCursors([...cursors, results.next_cursor]); }} />}>
        {!enabled ? <p>{preview ? "布局预览已停用账号数据加载。" : "此环境使用旧管理口令，账号管理未启用。"}</p>
          : error ? <p role="alert">{error} <Button variant="outline" onClick={() => setRefresh(v => v + 1)}>重新加载</Button></p>
          : !results ? <p role="status">正在加载…</p>
          : <DataTable columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rowOffset={(cursors.length - 1) * pageSize} rows={results.items} rowKey={a => a.id} className="whitespace-nowrap"
              empty={<p>没有符合条件的管理员账号。</p>} />}
      </ListPage>
      {enabled && selected && platform && (
        <AccountDetail
          key={selected.id}
          client={platform}
          actor={bootstrap!.principal.id}
          initial={selected}
          close={() => {
            setSelected(null);
            setRefresh((v) => v + 1);
          }}
        />
      )}
    </section>
  );
}

type Operation = "profile" | "setup" | "revoke" | "revokeOne";
function AccountDetail({
  client,
  actor,
  initial,
  close,
}: {
  client: AdminClient;
  actor: string;
  initial: Account;
  close: () => void;
}) {
  const path = "/admin-users/" + encodeURIComponent(initial.id);
  const [account, setAccount] = useState(initial),
    [username, setUsername] = useState(initial.username ?? "");
  const [sessions, setSessions] = useState<SessionRow[]>([]),
    [busy, setBusy] = useState(false),
    [ready, setReady] = useState(false);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [issued, setIssued] = useState<{
      setup_token: string;
      expires_at: string;
    } | null>(null);
  const [uncertain, setUncertain] = useState<Operation | null>(null),
    [verify, setVerify] = useState(false);
  const [authMethod, setAuthMethod] = useState<"password" | "token">(
      "password",
    ),
    [proof, setProof] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [setupRequest, setSetupRequest] = useState("");
  const [confirm, setConfirm] = useState<Operation | null>(null),
    [reload, setReload] = useState(0);
  const normalized = username.trim().toLowerCase(),
    dirty = normalized !== (account.username ?? "");
  const protectedRoot = initial.role === "superadmin" && actor !== initial.id;
  const rootSetup = initial.id === "root" && !account.username;
  useEffect(() => {
    const ctl = new AbortController();
    async function load() {
      const [details, records] = await Promise.all([
        client.request<Account>(path, undefined, ctl.signal),
        client.request<{ items: SessionRow[] }>(
          path + "/sessions",
          undefined,
          ctl.signal,
        ),
      ]);
      if (ctl.signal.aborted) return;
      setAccount(details);
      setUsername(details.username ?? "");
      setSessions(records.items);
      setReady(true);
    }
    void load().catch((e: Error) => {
      if (!ctl.signal.aborted) setError(e.message);
    });
    return () => ctl.abort();
  }, [client, path, reload]);
  async function reconcile() {
    setBusy(true);
    setError("");
    try {
      const [current, records] = await Promise.all([
        client.request<Account>(path),
        client.request<{ items: SessionRow[] }>(path + "/sessions"),
      ]);
      setAccount(current);
      setSessions(records.items);
      setReady(true);
      if (uncertain === "setup") {
        try {
          const result = await client.request<{
            issued: true;
            consumed: boolean;
          }>(path + "/password-setup/" + encodeURIComponent(setupRequest));
          setNotice(
            result.consumed
              ? "该凭据已兑换。"
              : "该凭据已签发。原明文无法再次显示，可重新签发。",
          );
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 404) throw e;
          setNotice("未查到该次签发记录，可重新发起。");
        }
      } else setNotice("已读取最新资料与会话，请核对后继续。");
      setUncertain(null);
      setConfirm(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function run(action: Operation) {
    setBusy(true);
    setError("");
    setNotice("");
    setIssued(null);
    try {
      if (action === "profile")
        await client.request(
          path,
          { username: normalized, revision: account.revision },
          undefined,
          { method: "PATCH" },
        );
      if (action === "setup") {
        const requestId = crypto.randomUUID();
        setSetupRequest(requestId);
        setIssued(
          await client.request(path + "/password-setup", {
            request_id: requestId,
            revision: account.revision,
          }),
        );
      }
      if (action === "revokeOne")
        await client.request(
          "/admin-auth/sessions/" + encodeURIComponent(sessionId),
          {},
          undefined,
          { method: "DELETE" },
        );
      if (action === "revoke")
        await client.request(path + "/sessions/revoke-all", {});
      setNotice(
        action === "profile"
          ? "用户名已保存。"
          : action.startsWith("revoke")
            ? "会话已撤销。"
            : "已签发一次性设置凭据。",
      );
      setReady(false);
      setReload((v) => v + 1);
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && e.uncertain) setUncertain(action);
      if (e instanceof ApiError && e.status === 409) setReady(false);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  async function reauth() {
    setBusy(true);
    setError("");
    try {
      await client.request(
        "/admin-auth/reauth",
        { [authMethod]: proof },
        undefined,
        { invalidateOnUnauthorized: false },
      );
      setProof("");
      setVerify(false);
      setNotice("已重新验证身份。");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <GuardedDialog
      title={"管理员账号 · " + account.name}
      description={account.id}
      dirty={dirty || !!proof}
      busy={busy || !!uncertain}
      onClose={close}
      wide
    >
      <p className="text-sm">
        手机号：{account.phone_masked || "未绑定"} · 最近登录：
        {account.last_login_at ? displayChinaTime(account.last_login_at) : "—"}
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {(!ready || uncertain) && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void reconcile()}
        >
          重新核实资料与会话
        </Button>
      )}
      {rootSetup && (
        <p className="text-sm">
          受保护账号须先通过受控初始化命令开通，再由账号本人维护。
        </p>
      )}
      <fieldset
        className="space-y-4"
        disabled={!ready || busy || !!uncertain || protectedRoot}
      >
        <label className="grid gap-1 text-sm">
          用户名
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <Button
          size="sm"
          disabled={rootSetup || !dirty || !normalized}
          onClick={() => void run("profile")}
        >
          保存用户名
        </Button>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={dirty || !account.username || account.disabled}
            onClick={() => setConfirm("setup")}
          >
            签发密码设置凭据
          </Button>
          <Button
            variant="outline"
            disabled={dirty}
            onClick={() => setConfirm("revoke")}
          >
            撤销全部会话
          </Button>
          <Button variant="outline" onClick={() => setVerify((v) => !v)}>
            重新验证身份
          </Button>
        </div>
        {confirm && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-sm">
              {confirm === "setup"
                ? "确认签发新的密码设置凭据？"
                : confirm === "revokeOne"
                  ? "确认撤销选定的管理会话？"
                  : "确认撤销该账号的全部管理会话？"}
            </p>
            <Button size="sm" onClick={() => void run(confirm)}>
              确认
            </Button>{" "}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirm(null)}
            >
              返回
            </Button>
          </div>
        )}
        {verify && (
          <div className="grid gap-2">
            <select
              aria-label="身份验证方式"
              value={authMethod}
              onChange={(e) => {
                setAuthMethod(e.target.value as "token" | "password");
                setProof("");
              }}
            >
              <option value="password">当前密码</option>
              <option value="token">管理 Token</option>
            </select>
            <Input
              aria-label="当前身份凭据"
              type="password"
              autoComplete="off"
              value={proof}
              onChange={(e) => setProof(e.target.value)}
            />
            <Button disabled={!proof} onClick={() => void reauth()}>
              验证
            </Button>
          </div>
        )}
      </fieldset>
      {issued && (
        <div className="rounded-md border p-3">
          <p className="text-sm">
            请将此一次性凭据交给账号使用者，有效期至{" "}
            {displayChinaTime(issued.expires_at)}。
          </p>
          <code className="select-all break-all">{issued.setup_token}</code>
        </div>
      )}
      <h3 className="font-medium">会话记录</h3>
      {ready && !sessions.length && (
        <p className="text-sm text-muted-foreground">暂无会话。</p>
      )}
      <ul className="space-y-1 text-sm">
        {sessions.map((s) => (
          <li key={s.id}>
            {methodLabel(s.login_method)} · {displayChinaTime(s.created_at)} ·{" "}
            {s.revoked_at ? "已撤销" : "到期 " + displayChinaTime(s.expires_at)}{" "}
            {actor === initial.id && (
                <Button
                  size="sm"
                  variant="link"
                  className="disabled:text-muted-foreground"
                  disabled={busy || dirty || !!uncertain || !!s.revoked_at || !(Date.parse(s.expires_at) > Date.now())}
                  onClick={() => {
                    setSessionId(s.id);
                    setConfirm("revokeOne");
                  }}
                >
                  撤销此会话
                </Button>
              )}
          </li>
        ))}
      </ul>
    </GuardedDialog>
  );
}
