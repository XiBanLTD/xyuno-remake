import { SelectControl } from '@xinyuzhou/admin-ui'
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useEffect, useState } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminRequest, ApiError, object, rows, str, type Row } from "../../infra/api";
import { useResourceRead } from "../../infra/resource";
import { useAdmin } from "../../auth/session";
import { numberText, percent } from "../analytics/statistics-summary";

type Action = "issue" | "reset";
type Operation = { action: Action; id: string; app: string; recovery: boolean; applications: Row[] };

type Receipt = Pick<Operation, "action" | "id" | "app">;
function readReceipt(key: string): Receipt | undefined {
  const raw = sessionStorage.getItem(key);
  if (!raw) return;
  const item = JSON.parse(raw);
  if (item && (item.action === "issue" || item.action === "reset") && typeof item.id === "string" &&
      /^[a-f0-9-]{36}$/i.test(item.id) && typeof item.app === "string") return item;
  throw new Error("无法读取本标签页的签发记录。");
}

function CredentialDialog({ row, operation, storageKey, close }: {row: Row; operation: Operation; storageKey: string; close: () => void}) {
  const {token} = useAdmin();
  const [app, setApp] = useState(operation.app);
  const [unknown, setUnknown] = useState(operation.recovery);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [expired, setExpired] = useState(false);
  const issue = operation.action === "issue";
  const actionName = issue ? "下发 SK" : "重置 SK";
  const path = "product/accounts/" + encodeURIComponent(str(row.id)) + "/sk";

  async function submit() {
    setBusy(true); setError("");
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({action:operation.action,id:operation.id,app}));
    } catch {
      setError("无法保存本次请求编号，请允许本页使用会话存储后再试。");
      setBusy(false);
      return;
    }
    try {
      const reply = await adminRequest(token,path,"POST",issue ? {action:"issue",app_id:app} : {action:"reset"},operation.id);
      if (reply.account_id !== row.id || reply.tenant_id !== row.tenant_id || typeof reply.issued_sk !== "string" || !reply.issued_sk) {
        setUnknown(true);
        setError("无法确认账号与签发结果，请核实原请求。");
        return;
      }
      sessionStorage.removeItem(storageKey);
      setSecret(reply.issued_sk);
      setUnknown(false);
    } catch (failure) {
      const e = failure as ApiError;
      const unresolved = !(e instanceof ApiError) || e.uncertain && (e.status !== 409 || e.code === "admin_result_unknown" || e.code === "sk_operation_pending");
      if (!unresolved) sessionStorage.removeItem(storageKey);
      setUnknown(unresolved);
      setExpired(!unresolved && (unknown || e.status === 409 || e.status === 403 || e.status === 404));
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true); setError("");
    } catch {
      setError("浏览器未能复制，请选中密钥后手动复制。");
    }
  }
  return <GuardedDialog title={secret ? "新 SK 已签发" : actionName} description={str(object(row.display).name) + " · " + str(row.id)}
      onClose={close} busy={busy || unknown} dirty={!secret && !unknown && !expired && issue && app !== operation.app}
      footer={secret ? <><Button variant="outline" onClick={copy}>{copied ? "已复制" : "复制 SK"}</Button><Button onClick={close}>完成</Button></> :
        <Button disabled={busy || expired || (issue && !app)} onClick={submit}>{busy ? "处理中…" : unknown ? "核实原请求" : "确认" + actionName}</Button>}>
    {secret ? <label className="admin-form-field"><span className="font-medium">新 SK</span><span className="admin-form-control grid gap-1.5"><Input readOnly autoComplete="off" spellCheck={false} value={secret} className="font-mono" onFocus={e=>e.target.select()}/>
      <span className="font-normal text-muted-foreground">请复制后交付给该账号。关闭窗口会清除本次展示的密钥。</span>
    </span></label> : <>
      {issue ? <label className="admin-form-field"><span className="font-medium">绑定应用</span><span className="admin-form-control grid gap-1.5"><SelectControl className="h-9 min-w-0 rounded-md border border-input bg-background px-2" disabled={busy || unknown || expired} value={app} onValueChange={e=>setApp(e)}>
          <option value="">选择应用</option>
          {operation.app && !operation.applications.some(item=>item.id === operation.app) && <option value={operation.app}>{operation.app}</option>}
          {operation.applications.map(item=><option key={str(item.id)} value={str(item.id)}>{str(item.name) || str(item.id)}</option>)}
        </SelectControl>
      </span></label> : <p className="text-sm">重置成功后，原 SK 将失效，用户需要重新登录。账号资料和历史用量保留。</p>}
      {unknown && <p role="status" className="text-sm">签发结果待确认。请使用原请求核实。</p>}
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </GuardedDialog>;
}

function TokenSummary({ path }: {path: string}) {
  const {data,error,loading,refresh} = useResourceRead(path + "/data-statistics");
  const model = object(data?.model), window = object(data?.window);
  return <section className="grid gap-2" aria-label="账号 Token 用量">
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h4 className="text-sm font-medium">账号 Token 用量</h4>
      {data && <span className="text-xs text-muted-foreground">{str(window.date_from)} 至 {str(window.date_to)}（北京时间）</span>}</div>
    {loading && !data && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取用量…</p></DeferredLoading>}
    {error && <p role="alert" className="text-sm">{error} <Button size="sm" variant="ghost" onClick={refresh}>重试用量查询</Button></p>}
    {data && <><dl className="grid grid-cols-3 gap-2">{[["输入 Token",model.input_tokens],["输出 Token",model.output_tokens],["已知合计",model.total_tokens]].map(([label,value])=>
      <div key={str(label)} className="min-w-0 rounded-lg bg-muted/50 px-3 py-2"><dt className="text-xs text-muted-foreground">{str(label)}</dt><dd className="mt-1 break-all text-sm font-semibold tabular-nums">{numberText(value)}</dd></div>)}</dl>
      <p className="text-xs text-muted-foreground">完整覆盖率 {percent(model.coverage_pct)} · 完整 {numberText(model.complete_count)} / {numberText(model.request_count)} 次请求。仅计入输入、输出完整且无冲突的记录。</p></>}
  </section>;
}

export function CustomerSk({row}: {row: Row}) {
  const {profile,token} = useAdmin();
  const path = "product/accounts/" + encodeURIComponent(str(row.id));
  const {data:retainedData,error,code,loading,refresh} = useResourceRead(path + "/sk");
  const unavailable=code === "sk_service_unavailable";
  const data=unavailable?undefined:retainedData;
  const [operation,setOperation] = useState<Operation>();
  const [receipt, setReceipt] = useState<{key: string; pending?: Receipt}>();
  const [storageError, setStorageError] = useState("");
  const [version,setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setReceipt(undefined); setStorageError("");
    async function read() {
      const actor = str(profile?.id) || Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),b=>b.toString(16).padStart(2,"0")).join("");
      const key = "xyuno:business:sk-request:" + JSON.stringify([actor,row.tenant_id,row.id]);
      const pending = readReceipt(key);
      if (active) setReceipt({key,pending});
    }
    void read().catch(()=>{if (active) setStorageError("无法读取本标签页的签发记录，请检查浏览器的会话存储权限。");});
    return ()=>{active=false;};
  },[profile?.id,token,row.tenant_id,row.id,version]);
  const serverPending = object(data?.pending);
  const pending = receipt?.pending ?? (serverPending.operation_id && (serverPending.action === "issue" || serverPending.action === "reset") ?
    {action:serverPending.action as Action,id:str(serverPending.operation_id),app:str(serverPending.app_id)} : undefined);
  function start(action: Action, recovery = false) {
    const applications = rows(data?.applications);
    setOperation({action, recovery, applications, id:recovery ? pending!.id : crypto.randomUUID(),
      app:recovery ? pending!.app : applications.length === 1 ? str(applications[0].id) : ""});
  }
  const app = rows(data?.applications).find(a => a.id === data?.app_id);
  return <section aria-label="模型访问" className="grid min-w-0 gap-4 rounded-lg border p-3">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid min-w-0 gap-1"><h3 className="text-sm font-semibold">模型访问</h3>
        {data && <><p className="break-all text-sm">{data.state === "bound" ? "已绑定 SK" : data.state === "unbound" ? "尚未绑定 SK" : "无法确认绑定状态"}{data.app_id && " · " + str(app?.name || data.app_id)}</p>
          {data.key_id && <p className="text-xs text-muted-foreground">密钥编号 ···{str(data.key_id).slice(-6)}</p>}
          {data.reason && <p className="text-xs text-muted-foreground">{str(data.reason)}</p>}</>}
      </div>
      {data && receipt && (pending ?
        <Button size="sm" variant="outline" onClick={()=>start(pending.action as Action,true)}>核实签发结果</Button> :
        data.can_issue === true ? <Button size="sm" onClick={()=>start("issue")}>下发 SK</Button> :
        data.can_reset === true ? <Button size="sm" variant="outline" onClick={()=>start("reset")}>重置 SK</Button> : null)}
    </div>
    {storageError && <p role="alert" className="text-sm text-destructive">{storageError}</p>}
    {loading && !data && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取 SK 绑定…</p></DeferredLoading>}
    {unavailable&&<div role="status" className="grid gap-1 rounded-md border bg-muted/30 p-3 text-sm"><p>当前本地未接入客户密钥查询，绑定状态未核实。</p><p className="text-xs text-muted-foreground">密钥管理服务未配置，暂不提供签发或重置。</p>{row.upstream_user_id&&<p className="break-all text-xs text-muted-foreground">业务留存的上游用户 ID：{str(row.upstream_user_id)}（尚未核实平台绑定）</p>}</div>}
    {error && !unavailable && <p role="alert" className="text-sm">{error} <Button size="sm" variant="ghost" onClick={refresh}>重试绑定查询</Button></p>}
    <div className="border-t pt-3"><TokenSummary path={path} /></div>
    {operation && receipt && <CredentialDialog row={row} operation={operation} storageKey={receipt.key} close={()=>{setOperation(undefined);setVersion(n=>n+1);refresh();}} />}
  </section>;
}
