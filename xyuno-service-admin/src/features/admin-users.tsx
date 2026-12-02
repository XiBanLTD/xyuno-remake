import { useTableColumns } from "@/lib/table-columns";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { StatusBadge } from "@/components/shared/status-badge";
import { ListPagination } from "@/components/shared/list-pagination";
import { ListToolbar } from "@/components/shared/list-layout";
import { ListLoading, ListState } from "@/components/shared/list-state";
import { useNumberedPaging, defaultTablePageSize, ListPage, DataTable, listTable, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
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
  phone_verified: boolean;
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
    [facets, setFacets] = useState<Record<string,string[]>>({});
  const [sort,setSort] = useState<TableSort>(null);
  const paging = useNumberedPaging(JSON.stringify([query,facets,sort]),defaultTablePageSize);
  const {page,pageSize} = paging;
  const hasFacets = Object.values(facets).some(values => values.length);
  function facet(key: string, options: readonly (readonly [string,string])[]) {
    return {options, values: facets[key] ?? [], onChange: (values:string[]) => {
      setFacets(previous => ({...previous,[key]:values}));
    }};
  }
  const [results, setResults] = useState<Results | null>(null),
    [selected, setSelected] = useState<Account | null>(null);
  const [refresh, setRefresh] = useState(0),
    [error, setError] = useState<Error | null>(null);
  const enabled = !preview && !legacyAuth;
  const [busy, setBusy] = useState(false);
  useEffect(() => { setResults(null); }, [enabled, platform, query, facets, page, pageSize, sort]);
  useEffect(() => {
    setError(null);
    if (!enabled || !platform) return;
    setBusy(true);
    const ctl = new AbortController();
    const params = new URLSearchParams({ limit: String(pageSize) });
    if (query.trim()) params.set("q", query.trim());
    for (const [key,values] of Object.entries(facets)) if (values.length) params.set(key,values.join(","));
    if (sort) params.set("sort", (sort.columnId === "status" ? "disabled" : sort.columnId === "last_login" ? "last_login_at" : sort.columnId) + ":" + sort.direction);
    params.set("page",String(page));
    const path = "/admin-users?" + params;
    setResults(previous => previous ?? platform.listSnapshot<Results>(path) ?? null);
    void platform
      .readList<Results>(path, ctl.signal)
      .then((r) => {
        if (!ctl.signal.aborted) setResults(r);
      })
      .catch((e: Error) => {
        if (!ctl.signal.aborted) { if (e instanceof ApiError && [401,403].includes(e.status)) setResults(null); setError(e); }
      }).finally(() => { if (!ctl.signal.aborted) setBusy(false); });
    return () => ctl.abort();
  }, [enabled, platform, query, facets, page, refresh, pageSize, sort]);
  const columns: DataColumn<Account>[] = [
    { id: "id", sortable: true, header: "账号 ID", cell: a => a.id || "—" },
    { id: "name", sortable: true, header: "名称", cell: a => a.name || "—" },
    { id: "username", sortable: true, header: "用户名", cell: a => a.username || "—" },
    { id: "phone", header: "手机号", cell: a => a.phone_masked || "—" },
    { id: "role", filter: facet("roles",[["superadmin","超级管理员"],["dealer","代理商"]]), header: "角色", cell: a => a.role === "superadmin" ? "超级管理员" : "代理商" },
    { id: "status", filter: facet("statuses",[["enabled","已启用"],["disabled","已停用"]]), header: "状态", cell: a => <StatusBadge value={a.disabled ? "已停用" : "已启用"} inTable /> },
    { id: "login", filter: facet("methods",[["password","密码"],["token","Token"],["sms","短信"],["none","未设置"]]), header: "登录方式", cell: a => [a.token_enabled && "Token", a.password_enabled && "密码", a.phone_verified && "短信"].filter(Boolean).join("、") || "—" },
    { id: "last_login", sortable: true, header: "最近登录", cell: a => a.last_login_at ? displayChinaTime(a.last_login_at) : "—" },
    { id: "actions", header: "操作", fixed: true, cell: a => <Button size="sm" variant="outline" onClick={() => setSelected(a)}>详情与安全</Button> },
  ];
  const columnPrefs = useTableColumns("service", "admin-users", columns);
  const loading = enabled && !error && !results;
  const reload = () => setRefresh(v => v + 1);
  let state;
  if (!enabled) {
    state = preview
      ? <ListState title="登录后查看管理员账号" text="布局预览已停用账号数据加载。" />
      : <ListState title="账号管理未启用" text="此环境使用旧管理口令。" />;
  } else if (error && !results) {
    const code = error instanceof ApiError ? error.status : undefined;
    state = <ListState error title={code === 403 ? "当前身份无权查看账号" : code === 503 ? "账号管理服务暂不可用" : "无法加载管理员账号"}
      text={error.message} action={code !== 403 && <Button variant="outline" size="sm" onClick={reload}>重新加载</Button>} />;
  }
  const filtered = Boolean(query.trim() || hasFacets);
  function clearFilters() {
    setQuery("");
    setFacets({});
    paging.first();
  }
  return (
    <section className="grid min-w-0 gap-5">
      <ListPage description="查看平台账号的登录方式、最近登录和管理会话。"
        actions={enabled && <Button variant="outline" asChild><Link to="/$module" params={{ module: "dealers" }}>代理商与权益</Link></Button>}
        filters={enabled && <ListToolbar refresh={<Button variant="outline" disabled={busy} onClick={reload}>刷新</Button>}>
            <Input
              className="h-8 w-52 max-w-full"
              aria-label="搜索管理员"
              value={query}
              placeholder="搜索账号 ID、用户名或名称"
              onChange={e => setQuery(e.target.value)}
            />

          </ListToolbar>}
        pagination={enabled && <ListPagination page={page} onPageChange={paging.goToPage} pageSize={pageSize} total={results?.total}
            busy={loading} hasNext={!!results?.next_cursor} onPageSize={paging.setPageSize}
            first={paging.first} previous={paging.previous} next={paging.next} />}>
        {results && error && <p role="alert">{error.message}</p>}
        {state ? <div className={listTable}>{state}</div> :
          <DataTable columnEditor={columnPrefs.editor} sorting={{ value: sort, onChange:setSort }} columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rowOffset={(page - 1) * pageSize}
            rows={results?.items ?? []} rowKey={a => a.id} className="whitespace-nowrap"
            loading={loading && !results && <ListLoading label="正在加载管理员账号…" />}
            empty={page > 1 ? <ListState title="本页暂无账号" action={<Button size="sm" variant="outline" onClick={paging.first}>回到第一页</Button>} />
              : filtered ? <ListState title="没有符合条件的管理员账号" text="可以更换搜索词或调整账号状态。"
                  action={<Button size="sm" variant="outline" onClick={clearFilters}>清除筛选</Button>} />
              : <ListState title="暂无管理员账号" />} />}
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
        <label className="admin-form-field"><span className="font-medium">用户名</span><span className="admin-form-control grid gap-1.5"><Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </span></label>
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
            <SelectControl
              aria-label="身份验证方式"
              value={authMethod}
              onValueChange={(e) => {
                setAuthMethod(e as "token" | "password");
                setProof("");
              }}
            >
              <option value="password">当前密码</option>
              <option value="token">管理 Token</option>
            </SelectControl>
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
