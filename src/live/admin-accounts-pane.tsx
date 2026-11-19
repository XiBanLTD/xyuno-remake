import { ListFooter, ListEmpty, ListIcon, ListPanel, ListSearch, listTable } from "./list-layout";
import { AccountHeader } from "./account-layout";
import { ListToolbar } from "./list-toolbar";
import { Choice } from "./components";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, download, rows, str, type Row } from "./api";
import { authRequest } from "./admin-auth";

import { accountsRequest } from "./admin-accounts-api";
import { BindPhone } from "./bind-phone";

function CreateAdministrator({token, close, saved}: { token: string; close: () => void; saved: () => void }) {
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [retry, setRetry] = useState(false);
  const [verifyMethod, setVerifyMethod] = useState<"password" | "token">();
  const [credential, setCredential] = useState("");
  const [error, setError] = useState("");
  const dirty = Boolean(name.trim() || username.trim() || password || credential);
  const id = "dealer_" + requestId.replaceAll("-", "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || (unknown && !retry)) return;
    setBusy(true);
    setError("");
    setRetry(false);
    try {
      if (verifyMethod) {
        await authRequest("reauth", "POST", token, { [verifyMethod]: credential });
        setCredential("");
        setVerifyMethod(undefined);
      }
      await accountsRequest(token, "", { request_id: requestId, name: name.trim(), username: username.trim().toLowerCase(), password });
      saved();
    } catch (cause) {
      const problem = cause as ApiError;
      setError(problem.message);
      if (problem.uncertain) setUnknown(true);
      if (problem.status === 403 && problem.message.includes("重新认证")) {
        try {
          const me = await authRequest("me", "GET", token);
          setVerifyMethod(me.login_method === "token" ? "token" : "password");
        } catch (err) {
          setError((err as Error).message);
        }
      }
      // A retry can race the original submission. Keep this request locked until we check its ID.
      if (unknown && problem.status === 409 && problem.message === "用户名已被使用。") {
        setUnknown(false);
      } else if (unknown && !problem.uncertain && problem.status !== 409) {
        setRetry(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function reconcile() {
    setBusy(true);
    setError("");
    try {
      await accountsRequest(token, "/" + id);
      saved();
    } catch (cause) {
      const err = cause as ApiError;
      setRetry(err.status === 404);
      setError(err.status === 404 ? "尚未查到此账号，可以使用同一请求继续提交。" : err.message);
    } finally {
      setBusy(false);
    }
  }

  return <GuardedDialog title="创建账号" onClose={close} dirty={dirty} busy={busy || unknown}
    footer={<>{unknown && <Button type="button" variant="outline" disabled={busy} onClick={reconcile}>核实创建结果</Button>}
      <Button type="submit" form="create-managed-admin" disabled={busy || (unknown && !retry)}>
        {busy ? "处理中…" : retry ? "继续同一请求" : "创建账号"}
      </Button></>}>
    <form id="create-managed-admin" className="grid gap-4" onSubmit={submit}>
      <fieldset disabled={busy || unknown} className="grid gap-3">
        <label className="grid gap-1 text-sm">显示名称<Input value={name} onChange={e => setName(e.target.value)} required maxLength={80} /></label>
        <label className="grid gap-1 text-sm">登录用户名<Input value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" required pattern="[A-Za-z0-9._\-]{3,64}" title="3–64 位字母、数字、点、下划线或短横线" /></label>
        <label className="grid gap-1 text-sm">初始密码<Input value={password} onChange={e => setPassword(e.target.value)} type="password" minLength={12} required autoComplete="new-password" placeholder="至少 12 个字符" /></label>
      </fieldset>
      {verifyMethod && <label className="grid gap-1 text-sm">{verifyMethod === "token" ? "你的管理 Token" : "你的管理员密码"}
        <Input type="password" value={credential} onChange={e => setCredential(e.target.value)} disabled={busy} autoComplete="off" required /></label>}
    </form>
    {unknown && <p role="status" className="text-sm">创建结果待核实。</p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </GuardedDialog>;
}

function adminLoginMethods(user: Row) {
  return [user.password_enabled && "密码", user.token_enabled && "Token", user.phone_masked && "短信"].filter(Boolean).join("、") || "未设置";
}

function adminScope(user: Row) {
  return user.role === "superadmin" ? "全平台" : "所属租户";
}

function lastLogin(user: Row) {
  return user.last_login_at ? new Date(str(user.last_login_at)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "尚无记录";
}

function exportAdminPage(items: Row[]) {
  const columns = ["账号 ID", "名称", "登录用户名", "管理范围", "登录方式", "状态", "最近登录"];
  const records = items.map(user => [
    str(user.id), str(user.name), str(user.username), adminScope(user), adminLoginMethods(user),
    user.disabled ? "已停用" : "正常", lastLogin(user),
  ]);
  const quote = (value: string) => {
    const cell = /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
    return '"' + cell.replaceAll('"', '""') + '"';
  };
  const csv = [columns, ...records].map(row => row.map(quote).join(",")).join("\r\n");
  download("管理员账号-当前页.csv", "\uFEFF" + csv, "text/csv;charset=utf-8");
}

export function AdminAccountsPane({token, tabs}: {token: string; tabs?: ReactNode}) {
  const [page, setPage] = useState<Row>();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [cursors, setCursors] = useState([""]);
  const [version, setVersion] = useState(0);
  const [create, setCreate] = useState(false);
  const [binding, setBinding] = useState<Row>();
  const [sms, setSms] = useState(false);
  useEffect(() => {
    let active = true;
    authRequest("config", "GET").then(config => { if (active) setSms((config.methods as Row)?.sms === true); }, () => {});
    return () => { active = false; };
  }, [token]);
  const [detail, setDetail] = useState<Row>();
  const [error, setError] = useState("");
  const cursor = cursors[cursors.length - 1];
  const items = rows(page?.items);
  useEffect(() => {
    const controller = new AbortController();
    setPage(undefined);
    setError("");
    const params = new URLSearchParams({ q: query, status, cursor, limit: "30" });
    accountsRequest(token, "?" + params, undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        if (Array.isArray(result.items)) setPage(result);
        else setError("未能读取管理员列表，请刷新。");
      }
    }, (problem: ApiError) => {
      if (!controller.signal.aborted) setError(problem.status === 401 ? "请使用管理员会话登录。" : problem.message);
    });
    return () => controller.abort();
  }, [token, query, status, cursor, version]);

  return <>
    <AccountHeader administrators tabs={tabs} actions={<>
      <Button variant="outline" title="导出当前页的管理员账号" disabled={!items.length} onClick={() => exportAdminPage(items)}>导出本页 CSV</Button>
      {page?.can_create === true && <Button onClick={() => setCreate(true)}><ListIcon name="plus" />创建账号</Button>}
    </>} />
    <ListPanel>
    <ListToolbar embedded loading={!page && !error} refresh={() => setVersion(v => v + 1)}>
      <form className="flex min-w-0 max-w-xl flex-[1_1_20rem] flex-wrap gap-2.5" onSubmit={event => {
        event.preventDefault();
        setCursors([""]);
        setQuery(search.trim());
      }}>
        <ListSearch value={search} onChange={setSearch} placeholder="搜索名称、用户名或账号 ID…" />
        <Choice inline label="账号状态" options={[[ "", "全部" ], [ "enabled", "正常" ], [ "disabled", "已停用" ]]} value={status}
          onChange={value => { setStatus(value); setCursors([""]); }} />
      </form>
    </ListToolbar>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p>
      : !page && <p role="status">正在读取管理员账号…</p>}
    <div className={listTable}>
      <Table>
        <TableHeader><TableRow>{["名称", "登录用户名", "管理范围", "登录方式", "状态", "最近登录", "操作"].map(h => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{items.map(u => <TableRow key={str(u.id)}>
          <TableCell><Button variant="link" onClick={() => setDetail(u)}>{str(u.name)}</Button></TableCell>
          <TableCell>{str(u.username) || "未设置"}</TableCell>
          <TableCell>{adminScope(u)}</TableCell>
          <TableCell>{adminLoginMethods(u)}</TableCell>
          <TableCell>{u.disabled ? "已停用" : "正常"}</TableCell>
          <TableCell>{lastLogin(u)}</TableCell>
          <TableCell><Button variant="outline" size="sm" onClick={() => setDetail(u)}>查看详情</Button></TableCell>
        </TableRow>)}
        </TableBody>
      </Table>
      {page && !items.length && <ListEmpty icon={<ListIcon name={query || status ? "search" : "user"} large />}
        title={query || status ? "没有符合条件的账号" : "暂无管理员账号"}
        description={query || status ? "试试其他名称或调整筛选条件。" : "管理员账号会显示在这里。"}
        action={query || status ? <Button variant="outline" onClick={() => {
          setCursors([""]); setQuery(""); setSearch(""); setStatus("");
        }}>重置筛选</Button> : page.can_create === true && <Button variant="outline" onClick={() => setCreate(true)}><ListIcon name="plus" />创建账号</Button>} />}
    </div>
    {page && <ListFooter summary={`本页 ${items.length} 个账号`}>
      {(cursors.length > 1 || !!page.next_cursor) && <>
      <Button variant="outline" disabled={cursors.length === 1} onClick={() => setCursors(old => old.slice(0, -1))}>上一页</Button>
      <Button variant="outline" disabled={!page.next_cursor} onClick={() => setCursors(old => [...old, str(page.next_cursor)])}>下一页</Button>
      </>}
    </ListFooter>}
    </ListPanel>
    {detail && <GuardedDialog title={str(detail.name)} onClose={() => setDetail(undefined)}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm">
        <dt>账号 ID</dt><dd className="break-all">{str(detail.id)}</dd>
        <dt>用户名</dt><dd>{str(detail.username) || "未设置"}</dd>
        <dt>管理范围</dt><dd>{adminScope(detail)}</dd>
        <dt>登录方式</dt><dd>{adminLoginMethods(detail)}</dd>
        <dt>绑定手机号</dt><dd>{str(detail.phone_masked) || "未绑定"}</dd>
        <dt>状态</dt><dd>{detail.disabled ? "已停用" : "正常"}</dd>
        <dt>最近登录</dt><dd>{lastLogin(detail)}</dd>
      </dl>
      {sms && !detail.disabled && <Button variant="outline" onClick={() => { setBinding(detail); setDetail(undefined); }}>
        {detail.phone_masked ? "更换手机号" : "绑定手机号"}</Button>}
    </GuardedDialog>}
    {binding && <BindPhone token={token} user={binding} close={() => setBinding(undefined)} saved={() => {
      setBinding(undefined); setVersion(v => v + 1);
    }} />}
    {create && <CreateAdministrator token={token} close={() => setCreate(false)} saved={() => {
      setCreate(false); setCursors([""]); setQuery(""); setSearch(""); setStatus(""); setVersion(v => v + 1);
    }} />}
  </>;
}
