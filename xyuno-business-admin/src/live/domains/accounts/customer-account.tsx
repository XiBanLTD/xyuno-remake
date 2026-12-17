import { accountReturnFilters } from "./account-return";
import { Link } from '@tanstack/react-router';
import { AccountRiskSummary } from './risk-source';
import { CopyableText } from "../../shared/copyable-text";
import { DetailField, DetailFields } from "../../shared/detail-fields";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { MetricLabel } from "../../shared/metrics/metric-help";
import { useEffect, useState } from "react";
import { RightDrawer } from "@/components/shared/right-drawer";
import { useAdmin } from "../../auth/session";
import { Button } from "@/components/ui/button";
import { adminRequest, rows, object, str, type Row } from "../../infra/api";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { CustomerOnlineTrend } from "./customer-online-trend";
import { CustomerCredit } from "./customer-credit";
import { CustomerHistory } from "./customer-history";
import { CustomerSk } from "./customer-sk";
import { AccountStatistics } from "../analytics/data-statistics";
import { useQuery } from "../../infra/query";
import { ActionDialog } from "../../shared/action-dialog";
import { display, title } from "../../shared/display";
import { formSpec } from "../../shared/operations/forms";

export function formatOnlineDuration(milliseconds: number) {
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
  if (minutes) return `${minutes} 分钟`;
  return `${Math.floor(milliseconds / 1000)} 秒`;
}

function FieldGroup({ heading, fields, legacy = false }: { heading: string; fields: [string, string, "copy"?][]; legacy?: boolean }) {
  return <section className="min-w-0">
    <h3 className="mb-2 text-sm font-semibold">{heading}</h3>
    {legacy ? <dl className="divide-y rounded-lg border px-3">
      {fields.map(([name, value]) => <div key={name} className="grid grid-cols-[6em_minmax(0,1fr)] items-baseline gap-3 py-2 text-sm">
        <dt className="text-muted-foreground"><MetricLabel label={name} /></dt>
        <dd className="break-words text-start [overflow-wrap:anywhere]">{value || "—"}</dd>
      </div>)}
    </dl> : <DetailFields className="rounded-lg border px-3">
      {fields.map(([name, value, mode]) => <DetailField key={name} label={<MetricLabel label={name} />}>{mode === "copy" ? <CopyableText value={value} label={name} /> : value}</DetailField>)}
    </DetailFields>}
  </section>;
}

function Identity({ row, editing = false, legacy = false }: { row: Row; editing?: boolean; legacy?: boolean }) {
  return <FieldGroup legacy={legacy} heading={editing ? "只读账号信息" : "账号信息"} fields={[
    ...(!editing ? [["显示名", str(object(row.display).name)] as [string, string]] : []), ["账号 ID", str(row.id), "copy"], ["所属租户", str(row.tenant_id), "copy"],
    ...(!editing ? [["账号状态", display(row.product_status)] as [string, string]] : []), ["注册来源", display(row.registration_source, "registration_source")],
    ["注册时间", display(row.created_at, "created_at")],
    ...(row.product_status === "suspended" ? [["停用原因", str(row.suspension_reason)] as [string, string]] : []),
  ]} />;
}

const operationNames: Record<string, string> = {
  account_credit_grant: "发放沙箱积分", account_sk_issue: "下发 SK", account_sk_reset: "重置 SK",
  account_name_update: "修改显示名", account_suspend: "停用账号", account_enable: "启用账号", account_beta_update: "修改内测资格",
  account_xiaohongshu_backfill: "补录小红书号", account_profile_update: "修改账号资料",
  account_xiaohongshu_update: "修改小红书号", account_create: "创建账号",
};

export function CustomerAccountDetails({ row, editing = false, legacy = false, onRefresh }: { row: Row; editing?: boolean; legacy?: boolean; onRefresh?: () => void }) {
  if (legacy) return <CustomerProfile row={row} legacy />;
  if (editing) return <CustomerProfile row={row} editing />;
  return <CustomerDetailTabs key={str(row.id)} row={row} onRefresh={onRefresh} />;
}
function CustomerDetailTabs({ row, onRefresh }: { row: Row; onRefresh?: () => void }) {
  const [query, update] = useQuery();
  return <Tabs value={query.view === "statistics" ? "statistics" : "profile"} onValueChange={view => update({view: view === "statistics" ? view : undefined})}>
    <TabsList aria-label="客户详情"><TabsTrigger value="profile">账号资料</TabsTrigger><TabsTrigger value="statistics">数据与用量</TabsTrigger></TabsList>
    <TabsContent value="profile" className="pt-3"><CustomerProfile row={row} onRefresh={onRefresh} /></TabsContent>
    <TabsContent value="statistics" className="pt-3"><AccountStatistics row={row} /></TabsContent>
  </Tabs>;
}
function CustomerProfile({row, editing = false, legacy = false, onRefresh}: {row: Row; editing?: boolean; legacy?: boolean; onRefresh?: () => void}) {
  const days = rows(row.days), operations = rows(row.actions);
  const { profile } = useAdmin();
  const [query] = useQuery();
  return <div className="grid min-w-0 gap-5">
    {!legacy && !editing && <AccountRiskSummary row={row} onRefresh={onRefresh} />}
    <Identity row={row} editing={editing} legacy={legacy} />
    {!editing && !legacy && profile.role === 'superadmin' && <Button variant="outline" asChild className="justify-self-start"><Link to="/$module" params={{module:'user-safety'}} search={{tenant_id:str(row.tenant_id),account_id:str(row.id),return_account_id:str(row.id),return_account_tenant:str(row.tenant_id),return_account_query:JSON.stringify(accountReturnFilters(query))}}>查看风险与人工复核依据</Link></Button>}
    {!editing && !legacy && <CustomerHistory account={row} />}
    {!editing && !legacy && <CustomerSk row={row} />}
    {!editing && !legacy && <CustomerCredit row={row} />}
    {!editing && !legacy && <section className="grid gap-2">
      <h3 className="text-sm font-semibold">个人资料</h3>
      {object(row.display).avatar && <img src={str(object(row.display).avatar)} alt="客户头像" referrerPolicy="no-referrer" className="size-14 rounded-full object-cover" />}
      <p className="whitespace-pre-wrap break-words text-sm">{str(object(row.display).bio) || "暂无个人简介"}</p>
    </section>}
    {editing ? <FieldGroup legacy={legacy} heading="绑定信息" fields={[
      ["上游用户 ID", str(row.upstream_user_id), "copy"],
    ]} /> : <FieldGroup legacy={legacy} heading={legacy ? "绑定信息" : "联系方式与资格"} fields={legacy ? [["小红书号", str(row.xiaohongshu_id)]] : [
      ["登录邮箱", str(row.email)], ["手机号", str(row.phone)], ["小红书号", str(row.xiaohongshu_id)],
      ["内测资格", display(row.is_beta, "is_beta")], ["上游用户 ID", str(row.upstream_user_id), "copy"],
    ]} />}
    <FieldGroup legacy={legacy} heading="活跃情况" fields={[
      ["累计在线", legacy ? (typeof row.online_ms === "number" ? formatOnlineDuration(row.online_ms) : "未提供") : formatOnlineDuration(Number(row.online_ms || 0))],
      ["最近活跃", display(row.last_active_at, "last_active_at")],
    ]} />
    <CustomerOnlineTrend days={days} />
    {legacy && !operations.length && <section><h3 className="mb-2 text-sm font-semibold">最近操作</h3><p className="text-sm text-muted-foreground">暂无操作记录。</p></section>}
    {!!operations.length && <section><h3 className="mb-2 text-sm font-semibold">最近操作</h3>
      <ul className="divide-y rounded-lg border px-3">{operations.map((op, i) => <li key={i} className="grid grid-cols-[6em_minmax(0,1fr)] gap-3 py-2 text-sm">
        <span>{operationNames[str(op.action)] || "运营操作"}</span>
        <span className="break-words text-start text-muted-foreground">{display(op.created_at, "created_at")}
          {op.actor_id && <span className="block">操作人：{str(op.actor_id)}</span>}
          {legacy && object(op.details).xiaohongshu_id && <span className="block">小红书号：{str(object(op.details).xiaohongshu_id)}</span>}
          {object(op.details).reason && <span className="block">原因：{str(object(op.details).reason)}</span>}
          {!legacy && profile.role === 'superadmin' && op.action === 'account_suspend' && object(object(op.details).risk_source).tenant_id === row.tenant_id && object(object(op.details).risk_source).account_id === row.id && str(object(object(op.details).risk_source).risk_review_id) && str(object(object(op.details).risk_source).audit_record_id) && <Link className="block text-primary underline" to="/$module" params={{module:'content-audits'}} search={{tab:'risk',risk_review_id:str(object(object(op.details).risk_source).risk_review_id)}}>查看关联复核工单</Link>}
        </span>
      </li>)}</ul>
    </section>}
  </div>;
}

export function CustomerAccountEditor({ accountId, onClose, onSaved }: { accountId: string; onClose: () => void; onSaved: () => void }) {
  const { token } = useAdmin();
  const [row, setRow] = useState<Row>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    adminRequest(token, "product/accounts/" + encodeURIComponent(accountId))
      .then(result => { if (current) setRow(result); })
      .catch((failure: Error) => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [accountId, token, attempt]);
  if (!row || row.product_status === "deactivated") {
    return <RightDrawer title="编辑客户账号" onClose={onClose}>
      {row ? <><p className="mb-4">该账号已注销，只能查看资料。</p><CustomerAccountDetails row={row} /></>
        : error ? <div role="alert" className="grid justify-items-start gap-3"><p>{error}</p>
          <Button variant="outline" onClick={() => { setError(""); setAttempt(n => n + 1); }}>重试</Button>
        </div> : <DeferredLoading><p role="status">正在读取账号资料…</p></DeferredLoading>}
    </RightDrawer>;
  }
  return <ActionDialog drawer inlineLabels spec={formSpec("accounts", "编辑客户账号", row)} onClose={onClose} onSaved={onSaved}>
    <div className="mt-6 border-t pt-5">
      <CustomerAccountDetails row={row} editing />
    </div>
  </ActionDialog>;
}

export function SuspensionSwitch({ row, onChange }: { row: Row; onChange: () => void }) {
  const suspended = row.product_status === "suspended";
  const disabled = !["active", "suspended"].includes(str(row.product_status));
  return <div className="inline-flex items-center gap-2 whitespace-nowrap">
    <Button type="button" variant="outline" role="switch" aria-checked={suspended}
      aria-label={`停用账号：${title(row)}`} disabled={disabled} onClick={onChange}
      className="h-5 w-9 shrink-0 justify-start rounded-full border-input bg-muted p-0.5 hover:bg-muted aria-checked:justify-end aria-checked:border-primary aria-checked:bg-primary">
      <span aria-hidden className={`size-3.5 rounded-full ${suspended ? "bg-primary-foreground" : "bg-muted-foreground"}`} />
    </Button>
    <span className="text-xs text-muted-foreground">{display(row.product_status)}</span>
  </div>;
}
