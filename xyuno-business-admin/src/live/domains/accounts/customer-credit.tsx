import { UnitInput } from "@/components/ui/unit-input";
import { ListPagination } from "../../shared/lists/list-pagination";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { stateNames } from "../workflows/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GuardedDialog } from "@/components/shared/dialog";
import { ApiError, adminRequest, apiPath, object, rows, str, type Row } from "../../infra/api";
import { credits, ledgerKinds } from "../billing/billing-display";
import { useResourceRead } from "../../infra/resource";
import { grantMicrocredits } from "./credit-grant-amount";
import { useAdmin } from "../../auth/session";

type Grant = { id: string; amount: string; reason: string };
type Stage = "edit" | "confirm" | "verify" | "retry";

function GrantDialog({ account, storageKey, pending, clearPending, close, success }: {
  account: Row; storageKey: string; pending?: Grant; clearPending: () => void; close: () => void; success: (result: Row) => void;
}) {
  const { token } = useAdmin();
  const [amount, setAmount] = useState(pending?.amount ?? "");
  const [reason, setReason] = useState(pending?.reason ?? "");
  const [stage, setStage] = useState<Stage>(pending ? "verify" : "edit");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const operation = useRef(pending);
  const unresolved = stage === "verify" || stage === "retry";
  const path = "product/accounts/" + encodeURIComponent(str(account.id)) + "/credit-grants";

  function confirm() {
    try {
      grantMicrocredits(amount.trim());
      if (!reason.trim() || reason.trim().length > 200) throw new Error("请填写 1 至 200 字的发放原因。");
      setError(""); setStage("confirm");
    } catch (e) { setError((e as Error).message); }
  }

  async function run() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    let writing = false;
    try {
      const grant = operation.current ?? { id: crypto.randomUUID(), amount: amount.trim(), reason: reason.trim() };
      let result: Row;
      if (stage === "verify") {
        const receipt = await adminRequest(token, path + "/" + grant.id);
        if (receipt.found === false) { setStage("retry"); return; }
        result = object(receipt.result);
      } else {
        sessionStorage.setItem(storageKey, JSON.stringify(grant));
        operation.current = grant;
        writing = true;
        result = await adminRequest(token, path, "POST", { amount: grant.amount, reason: grant.reason }, grant.id);
      }
      if (result.account_id !== account.id || result.operation_id !== grant.id ||
          !(result.work_order_id && result.work_order_state || result.legacy_direct === true && result.entry_id && result.wallet) ||
          str(result.amount_microcredits) !== String(grantMicrocredits(grant.amount)) || result.reason !== grant.reason) {
        setStage("verify"); throw new Error("回执与本次申请信息不符，请核实原请求。");
      }
      sessionStorage.removeItem(storageKey);
      success(result);
    } catch (e) {
      const failure = e as ApiError;
      const deniedDuringRecovery = unresolved && [401,403,404].includes(failure.status);
      const knownConflict = ["billing_unavailable","account_unavailable","idempotency_conflict"].includes(failure.code);
      const rejected = failure instanceof ApiError && (!unresolved && failure.code === "case_archive_required" ||
        failure.status >= 400 && failure.status < 500 && ![408,429].includes(failure.status) &&
        failure.code !== "invalid_response" && (failure.status !== 409 || knownConflict));
      if (writing && rejected && !deniedDuringRecovery) {
        sessionStorage.removeItem(storageKey); operation.current = undefined; clearPending(); setStage("edit");
      } else if (writing || unresolved) setStage("verify");
      setError(failure.message);
    } finally { lock.current = false; setBusy(false); }
  }
  return <GuardedDialog title="申请发放沙箱积分" description={str(object(account.display).name) + " · " + str(account.id)}
    busy={busy || unresolved} dirty={!!(amount.trim() || reason.trim())}
    onClose={close} footer={<>
      {stage === "confirm" && <Button disabled={busy} variant="outline" onClick={() => setStage("edit")}>返回修改</Button>}
      <Button disabled={busy} onClick={stage === "edit" ? confirm : run}>
        {busy ? "处理中…" : ({edit:"核对申请信息",confirm:"提交申请",verify:"核实原请求",retry:"按原请求重试"})[stage]}
      </Button></>}>
    {stage === "edit" ? <>
      <label className="admin-form-field"><span className="font-medium">申请积分</span><span className="admin-form-control grid gap-1.5"><UnitInput unit="积分" className="w-48" value={amount} inputMode="decimal" placeholder="最多六位小数" onChange={e=>setAmount(e.target.value)}/></span></label>
      <label className="admin-form-field"><span className="font-medium">发放原因</span><span className="admin-form-control grid gap-1.5"><Textarea className="min-h-20" value={reason} onChange={e=>setReason(e.target.value)}/></span></label>
    </> : <div className="grid gap-2 text-sm">
      <p>工单审核通过并执行成功后，积分将计入钱包。</p><p>申请数量 <strong>{amount.trim()} 积分</strong></p><p className="break-words whitespace-pre-wrap">发放原因　{reason.trim()}</p>
      {unresolved && <p role="status">{stage === "retry" ? "尚未查到申请回执，可按原编号和原参数重试。" : "申请结果待确认，请核实原请求。"}</p>}
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </GuardedDialog>;
}

export function CustomerCredit({row}: {row: Row}) {
  const { profile, token } = useAdmin();
  const [legacyActor,setLegacyActor] = useState<{token:string; id:string}>();
  useEffect(() => {
    if (profile.id || !token) return;
    let active = true;
    async function identify() {
      const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
      const id = Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
      if (active) setLegacyActor({token,id});
    }
    void identify();
    return () => {active = false;};
  },[profile.id,token]);
  const actor = profile.id || (legacyActor?.token === token && legacyActor.id);
  const storageKey = actor ? "xyuno:business:credit-grant:" + JSON.stringify([actor,row.tenant_id,row.id]) : "";
  return <CreditWallet key={storageKey + str(row.id)} row={row} storageKey={storageKey}/>;
}

function CreditWallet({row, storageKey}: {row: Row; storageKey: string}) {
  const [initial] = useState((): {pending?: Grant; error?: string} => {
    if (!storageKey) return {};
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return {};
      const pending = JSON.parse(raw) as Grant;
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(pending.id) || !grantMicrocredits(pending.amount) || !pending.reason.trim()) throw new Error();
      return {pending};
    } catch { return {error:"无法读取本标签页的发放记录。请检查会话存储后重新打开账号。"}; }
  });
  const [pending, setPending] = useState(initial.pending);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<Row>();
  const [cursors, setCursors] = useState<string[]>([]);
  const [pageSize, setPageSize] = useState(10);
  const params = new URLSearchParams({account_id:str(row.id),limit:String(pageSize)});
  if (cursors.length) params.set("cursor",cursors[cursors.length-1]);
  const { data, error, code, loading, refresh } = useResourceRead(apiPath("product/billing", params), true);
  const wallet = object(data?.wallet), ledger = object(data?.ledger);
  const entries = rows(ledger.items);
  return <section aria-label="沙箱积分钱包" className="grid gap-3 rounded-lg border p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">沙箱积分钱包</h3>
      <Button variant="outline" size="sm" disabled={!pending && (!storageKey || !!initial.error || data?.can_grant !== true)}
        onClick={()=>setOpen(true)}>{pending ? "核实申请结果" : "申请发放积分"}</Button>
    </div>
    <dl className="grid grid-cols-3 gap-2">
      {([["总积分","balance"],["预留积分","held"],["可用积分","available"]]).map(([label,key])=><div key={key}><dt className="text-xs text-muted-foreground">{label}</dt>
        <dd className="break-all font-medium tabular-nums">{credits(wallet[key])}</dd></div>)}
    </dl>
    {!pending && data && data.can_grant !== true && <p className="text-xs text-muted-foreground">当前身份不能为该账号发放积分，或账号未处于正常状态。</p>}
    {initial.error && <p role="alert">{initial.error}</p>}
    {error && <p role="alert">{code === "billing_unavailable" ? "请先完成 SK 或计费身份绑定。" : error} <Button variant="ghost" size="sm" onClick={refresh}>重查钱包</Button></p>}
    {loading && !data && <DeferredLoading><p role="status">正在读取钱包…</p></DeferredLoading>}
    {result && (result.legacy_direct === true
      ? <p role="status">历史发放已到账 {credits(result.amount_microcredits)} 积分 · 流水编号 {str(result.entry_id)}</p>
      : <div role="status" className="grid gap-1"><p>已提交 {credits(result.amount_microcredits)} 积分申请 · {stateNames[str(result.work_order_state)] || str(result.work_order_state)}</p>
          <Link className="break-all text-primary underline" to="/$module" params={{module:"work-orders"}} search={{source:"credit_grant",record:str(result.work_order_id),return_account_id:str(row.id),return_account_tenant:str(row.tenant_id)}}>查看工单 {str(result.work_order_id)}</Link>
        </div>)}
    {data && <div className="grid gap-2 border-t pt-2"><h4 className="font-medium">积分流水</h4>
      {entries.length ? <ul className="divide-y">{entries.map(entry=><li key={str(entry.id)} className="grid grid-cols-[1fr_auto] gap-x-2 py-2">
        <span>{ledgerKinds[str(entry.kind)] ?? str(entry.kind)}</span><span className="tabular-nums">{credits(entry.amount)}</span>
        <span className="break-words text-xs text-muted-foreground">{str(entry.reason)}</span>
        <time className="text-end text-xs text-muted-foreground">{entry.created_at ? new Date(str(entry.created_at)).toLocaleString("zh-CN") : "—"}</time>
      </li>)}</ul> : <p className="text-muted-foreground">暂无积分流水</p>}
      <ListPagination page={cursors.length + 1} pageSize={pageSize} count={entries.length} loading={loading}
        hasPrevious={cursors.length > 0} hasNext={!!ledger.next_cursor} lastVisitedPage={cursors.length + 1}
        onPageSizeChange={size => {setPageSize(size);setCursors([]);}} onPageChange={page => setCursors(cursors.slice(0,page - 1))}
        onPrevious={() => setCursors(cursors.slice(0,-1))} onNext={() => setCursors([...cursors,str(ledger.next_cursor)])} />
    </div>}
    {open && <GrantDialog account={row} storageKey={storageKey} pending={pending} clearPending={()=>setPending(undefined)} close={()=>setOpen(false)}
      success={receipt=>{setOpen(false);setPending(undefined);setResult(receipt);setCursors([]);refresh();}}/>}
  </section>;
}
