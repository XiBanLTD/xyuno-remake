import { RequestNotification } from "../../shared/lists/request-notification";
import { useListRead } from '../../infra/list-read';
import { useTableColumns } from "@/lib/table-columns";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { TableText } from "@/components/ui/table";
import { ListPagination, parseUrlSort, urlSort, useUrlNumberedPaging } from "../../shared/lists/list-pagination";
import { useQuery } from "../../infra/query";
import { useAdmin } from "../../auth/session";
import { AdminAccountActions } from "./admin-account-actions";
import { ListEmpty, ListIcon, ListSearch } from "../../shared/lists/list-layout";
import { DataTable, ListPage, type TableSort } from "@xinyuzhou/admin-ui";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, apiPath, download, rows, str, type Row } from "../../infra/api";
import { authRequest } from "../../auth/admin-auth";

import { accountsRequest } from "./admin-accounts-api";
import { BindPhone } from "../../auth/bind-phone";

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
        <label className="admin-form-field"><span className="font-medium">显示名称</span><span className="admin-form-control grid gap-1.5"><Input value={name} onChange={e => setName(e.target.value)} required maxLength={80} /></span></label>
        <label className="admin-form-field"><span className="font-medium">登录用户名</span><span className="admin-form-control grid gap-1.5"><Input value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" required pattern="[A-Za-z0-9._\-]{3,64}" title="3–64 位字母、数字、点、下划线或短横线" /></span></label>
        <label className="admin-form-field"><span className="font-medium">初始密码</span><span className="admin-form-control grid gap-1.5"><Input value={password} onChange={e => setPassword(e.target.value)} type="password" minLength={12} required autoComplete="new-password" placeholder="至少 12 个字符" /></span></label>
      </fieldset>
      {verifyMethod && <label className="admin-form-field"><span className="font-medium">{verifyMethod === "token" ? "你的管理 Token" : "你的管理员密码"}</span><span className="admin-form-control grid gap-1.5"><Input type="password" value={credential} onChange={e => setCredential(e.target.value)} disabled={busy} autoComplete="off" required /></span></label>}
    </form>
    {unknown && <p role="status" className="text-sm">创建结果待核实。</p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </GuardedDialog>;
}

function adminLoginMethods(user: Row) {
  return [user.password_enabled && "密码", user.token_enabled && "Token", user.phone_verified && "短信"].filter(Boolean).join("、") || "未设置";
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

const facetKeys = ["roles", "methods", "statuses"] as const;
export function AdminAccountsPane({token, tabs}: {token: string; tabs?: ReactNode}) {
  // Search, facets, sort and page live in the URL so a refresh or a shared link keeps the same view.
  const [route, patchRoute] = useQuery();
  const paging = useUrlNumberedPaging(route, patchRoute);
  const query = route.q || "";
  const [search, setSearch] = useState(query);
  useEffect(() => setSearch(query), [query]);
  const facets = Object.fromEntries(facetKeys.map(key => [key, route[key]?.split(",").filter(Boolean) ?? []]));
  const hasFacets = Object.values(facets).some(values => values.length);
  const resetView = () => patchRoute({ q: undefined, sort: undefined, ...Object.fromEntries(facetKeys.map(key => [key, undefined])), ...paging.reset });
  function facet(key: typeof facetKeys[number], options: readonly (readonly [string,string])[]) {
    return {options, values: facets[key], onChange: (values:string[]) => patchRoute({ [key]: values.join(",") || undefined, ...paging.reset })};
  }
  const sort = parseUrlSort(route.sort);
  const setSort = (next: TableSort) => patchRoute({ sort: urlSort(next), ...paging.reset });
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
  const [detailState, setDetailState] = useState({ dirty: false, busy: false });
  const { profile } = useAdmin();
  const { page:pageNumber, pageSize } = paging;
  const params = new URLSearchParams({ q: query, page:String(pageNumber), limit: String(pageSize) });
  for (const [key,values] of Object.entries(facets)) if (values.length) params.set(key,values.join(','));
  if (sort) params.set("sort", (sort.columnId === "status" ? "disabled" : sort.columnId === "lastLogin" ? "last_login_at" : sort.columnId) + ":" + sort.direction);
  const { data: page, loading, error: readError } = useListRead(token, apiPath('admin-users', params), version, true,
    signal => accountsRequest(token, apiPath("", params), undefined, signal).then(result => {
      if (!Array.isArray(result.items)) throw new Error("未能读取管理员列表，请刷新。");
      return result;
    }));
  const items = rows(page?.items);
  const columnPrefs = useTableColumns<Row>("business", "accounts.admins", [
      { id: "name", sortable: true, header: "名称", cell: u => <Button variant="link" className="px-0" onClick={() => setDetail(u)}><TableText interactive>{str(u.name)}</TableText></Button> },
      { id: "username", sortable: true, header: "登录用户名", cell: u => str(u.username) || "未设置" },
      { id: "scope", filter: facet("roles",[["superadmin","全平台"],["dealer","所属租户"]]), header: "管理范围", cell: adminScope },
      { id: "login", filter: facet("methods",[["password","密码"],["token","Token"],["sms","短信"],["none","未设置"]]), header: "登录方式", cell: adminLoginMethods },
      { id: "status", filter: facet("statuses",[["enabled","已启用"],["disabled","已停用"]]), header: "状态", cell: u => <StatusBadge tone={u.disabled ? "neutral" : "success"}>{u.disabled ? "已停用" : "正常"}</StatusBadge> },
      { id: "lastLogin", sortable: true, header: "最近登录", cell: lastLogin },
      { id: "actions", fixed: true, header: "操作", cell: u => <Button variant="outline" size="sm" onClick={() => setDetail(u)}>查看详情</Button> },
    ]);
  return <>
    <ListPage tabs={tabs}
      filters={<ListToolbar actions={<>
      <Button variant="outline" title="导出当前页的管理员账号" disabled={!items.length} onClick={() => exportAdminPage(items)}>导出 CSV</Button>
      {page?.can_create === true && <Button onClick={() => setCreate(true)}><ListIcon name="plus" />创建账号</Button>}
    </>} embedded loading={loading} refresh={() => setVersion(v => v + 1)}>
      <form className="flex min-w-0 max-w-full flex-wrap items-center gap-2" onSubmit={event => {
        event.preventDefault();
        patchRoute({ q: search.trim() || undefined, ...paging.reset });
      }}>
        <ListSearch value={search} onChange={setSearch} placeholder="搜索名称、用户名或账号 ID…" />

      </form>
    </ListToolbar>}
      pagination={page && <ListPagination page={paging.page} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous}
        hasNext={!!page.next_cursor} onNext={paging.next}
        count={items.length} total={typeof page.total === "number" ? page.total : undefined} />}>
    <RequestNotification message={readError} retained={!!page} onRetry={()=>setVersion(v=>v+1)}/>
    {!readError && !page && <DeferredLoading><p role="status">正在读取管理员账号…</p></DeferredLoading>}
    <DataTable columnEditor={columnPrefs.editor} sorting={{ value:sort, onChange:setSort }} rows={items} rowKey={u => str(u.id)} rowOffset={(paging.page - 1) * paging.pageSize} columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} empty={!readError && page && <ListEmpty icon={<ListIcon name={query || hasFacets ? "search" : "user"} large />}
        title={query || hasFacets ? "没有符合条件的账号" : "暂无管理员账号"}
        description={query || hasFacets ? "试试其他名称或调整筛选条件。" : "管理员账号会显示在这里。"}
        action={query || hasFacets ? <Button variant="outline" onClick={() => {
          setSearch(""); resetView();
        }}>重置筛选</Button> : page.can_create === true && <Button variant="outline" onClick={() => setCreate(true)}><ListIcon name="plus" />创建账号</Button>} />} />
    </ListPage>
    {detail && <GuardedDialog title={str(detail.name)} onClose={() => { setDetail(undefined); setDetailState({ dirty: false, busy: false }); }}
      dirty={detailState.dirty} busy={detailState.busy} wide>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm">
        <dt>账号 ID</dt><dd className="break-all">{str(detail.id)}</dd>
        <dt>用户名</dt><dd>{str(detail.username) || "未设置"}</dd>
        <dt>管理范围</dt><dd>{adminScope(detail)}</dd>
        <dt>登录方式</dt><dd>{adminLoginMethods(detail)}</dd>
        <dt>绑定手机号</dt><dd>{str(detail.phone_masked) || "未绑定"}</dd>
        <dt>状态</dt><dd>{detail.disabled ? "已停用" : "正常"}</dd>
        <dt>最近登录</dt><dd>{lastLogin(detail)}</dd>
      </dl>
      {sms && <Button variant="outline" disabled={!!detail.disabled || detailState.busy} onClick={() => { setBinding(detail); setDetail(undefined); }}>
        {detail.phone_verified ? "更换手机号" : detail.phone_masked ? "验证手机号" : "绑定手机号"}</Button>}
      <AdminAccountActions key={str(detail.id)} token={token} user={detail} actorId={str(profile.id)} onState={setDetailState} onChanged={() => setVersion(v => v + 1)} />
    </GuardedDialog>}
    {binding && <BindPhone token={token} user={binding} close={() => setBinding(undefined)} saved={() => {
      setBinding(undefined); setVersion(v => v + 1);
    }} />}
    {create && <CreateAdministrator token={token} close={() => setCreate(false)} saved={() => {
      setCreate(false); setSearch(""); resetView(); setVersion(v => v + 1);
    }} />}
  </>;
}
