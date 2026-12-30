import { SelectControl } from '@xinyuzhou/admin-ui'
import { Checkbox } from '@/components/ui/checkbox'
import { ListPagination, useListPaging } from "../../shared/lists/list-pagination";
import { useState } from "react";
import { toast } from "sonner";
import { WorkflowDialog } from "./dialog";
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ReviewerPicker } from "./reviewers";
import { apiPath, object, rows, str, type Row } from "../../infra/api";
import { FilterField, ListPage } from "@xinyuzhou/admin-ui";
import { ListEmpty } from "../../shared/lists/list-layout";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { actionNames, canonicalSet, domainNames, sourceMatchesDomain, ReadFeedback, selectClass, sourceNames, strings, useCommand, useResource, WriteFeedback } from "./shared";

import { CheckEditor, defaultChecks, readChecks } from "./checklist";

const workflowPath = "product/workflows";
const reportActions = ["none", "hide", "suspend", "hide_suspend", "reject_review"];
const approvalActions: Record<string, string> = { generation: "release", publication: "publish", creator: "approve", report: "hide", support: "resolve", credit_grant: "grant_credit", payment_review: "record_conclusion", notice_grant: "send_notice", creator_settlement: "apply_settlement" };
const initialActions = (source: string) => [approvalActions[source]];
function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter(v => v !== value) : [...values, value];
}

function Editor({ item, actor, tenantDefault, preferredSource, allowedSources, allowedReportActions, explicitTenant, canSuspend, close, saved }: {
  item?: Row; actor: string; tenantDefault: string; preferredSource: string; allowedSources?: string[]; allowedReportActions?: string[]; explicitTenant?: boolean; canSuspend: boolean; close: () => void; saved: () => void;
}) {
  const base = object(item?.draft), startSource = str(item?.source) || preferredSource || "generation";
  const [source, setSource] = useState(startSource);
  const tenant = str(item?.tenant_id) || tenantDefault;
  const [name, setName] = useState(str(base.name) || sourceNames[startSource]), [reviewers, setReviewers] = useState(strings(base.reviewers));
  const [actions, setActions] = useState(item ? strings(base.actions) : initialActions(startSource)), [reasonText, setReasonText] = useState(strings(base.reasons).join("\n"));
  const initialChecks = item ? readChecks(base) : defaultChecks(startSource);
  const [checks, setChecks] = useState(initialChecks);
  const initialSla = typeof base.sla_hours === "number" ? String(base.sla_hours) : "";
  const [slaText, setSlaText] = useState(initialSla);
  const sla = slaText.trim(), slaValid = !sla || (/^\d+$/.test(sla) && Number(sla) >= 1 && Number(sla) <= 720);
  const config = { ...(sla && slaValid ? { sla_hours: Number(sla) } : {}), checks: checks.map(c => ({ ...c, title: c.title.trim(), description: c.description.trim() })), name: name.trim(), reviewers: canonicalSet(reviewers), actions: canonicalSet(actions), reasons: [...new Set(reasonText.split("\n").map(r => r.trim()).filter(Boolean))] };
  const initial = { ...(initialSla ? { sla_hours: Number(initialSla) } : {}), checks: initialChecks, name: str(base.name) || sourceNames[startSource], reviewers: canonicalSet(strings(base.reviewers)), actions: canonicalSet(item ? strings(base.actions) : initialActions(startSource)), reasons: strings(base.reasons) };
  const dirty = source !== startSource || JSON.stringify(initial) !== JSON.stringify(config);
  const command = useCommand(saved);
  const changeSource = (value: string) => {
    if (name === sourceNames[source]) setName(sourceNames[value]);
    if (JSON.stringify(checks) === JSON.stringify(defaultChecks(source))) setChecks(defaultChecks(value));
    setSource(value); setActions(initialActions(value));
  };
  const approve = actions.map(a => actionNames[a]).join(" / ");
  return <WorkflowDialog title={item ? "编辑流程草稿" : "新建流程"} dirty={dirty} busy={command.locked} onClose={close} wide
    footer={<Button type="submit" form="workflow-editor" disabled={command.locked || !tenant || checks.some(c => !c.title.trim()) || !slaValid || (!!item && !dirty)}>保存草稿</Button>}>
    <form id="workflow-editor" onSubmit={e => {
      e.preventDefault();
      if (!config.name || !tenant.trim() || checks.some(c => !c.title.trim()) || !slaValid) return;
      const path = item ? workflowPath + "/" + encodeURIComponent(str(item.id)) + "/draft" : workflowPath;
      command.submit(path, item ? { revision: item.revision, config } : { ...(source === "credit_grant" || explicitTenant ? {tenant_id:tenant} : {}), domain: ["report", "creator", "support", "credit_grant", "payment_review", "notice_grant", "creator_settlement"].includes(source) ? source : "review", source, config });
    }}>
      <fieldset disabled={command.locked} className="grid gap-4 text-sm">
        <label className="admin-form-field"><span className="font-medium">来源业务</span><span className="admin-form-control grid gap-1.5"><SelectControl className={selectClass} disabled={!!item || preferredSource === "credit_grant" || allowedSources?.length === 1} value={source} onValueChange={e => changeSource(e)}>
          {Object.entries(sourceNames).filter(([value]) => !allowedSources || allowedSources.includes(value)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</SelectControl></span></label>
        {(source === "credit_grant" || explicitTenant) && tenant && <p>流程所属租户　{tenant}</p>}
        {!tenant && <p role="alert" className="text-destructive">无法确定新流程的归属。请使用有明确归属的管理账号创建流程。</p>}
        <label className="admin-form-field"><span className="font-medium">流程名称</span><span className="admin-form-control grid gap-1.5"><Input required maxLength={80} value={name} onChange={e => setName(e.target.value)} /></span></label>
        <label className="admin-form-field"><span className="font-medium">处理时限<span className="block text-xs font-normal text-muted-foreground">自提交时起算，留空不设时限；超时只提示，不会自动转派。</span></span>
          <span className="admin-form-control grid gap-1.5"><span className="flex items-center gap-2"><Input className="w-28" inputMode="numeric" aria-invalid={!slaValid} aria-describedby="workflow-sla-hint" value={slaText} onChange={e => setSlaText(e.target.value)} placeholder="不限" /><span>小时</span></span>
            <span id="workflow-sla-hint" className={slaValid ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>{slaValid ? "1–720 的整数，随发布的版本生效。" : "请输入 1–720 的整数小时。"}</span></span></label>
        <section className="grid gap-2 rounded-lg border p-3"><h3 className="font-semibold">审核人员</h3>
          <ReviewerPicker selected={reviewers} set={setReviewers} actor={actor} tenant={tenant.trim()} />
          <p className="text-xs text-muted-foreground">{reviewers.length === 1 ? "新工单将直接分配给此人。" : "选择多人后，由其中一人领取工单。"}</p></section>
        <CheckEditor checks={checks} set={setChecks} />
        <section className="grid gap-2 rounded-lg border p-3"><h3 className="font-semibold">{source === "report" ? "举报成立后的可选处置" : source === "payment_review" ? "提交结论后的动作" : "审核通过后的动作"}</h3>
          {source === "report" ? (allowedReportActions || reportActions).map(a => <label key={a} className="flex items-center gap-2"><Checkbox  checked={actions.includes(a)}
            disabled={a.includes("suspend") && !canSuspend} onCheckedChange={() => setActions(toggle(actions, a))} />{actionNames[a]}</label>) : <p>{approve}</p>}
          <label className="admin-form-field mt-1"><span className="font-medium">快捷原因（每行一条）</span><span className="admin-form-control grid gap-1.5"><Textarea value={reasonText} onChange={e => setReasonText(e.target.value)} /></span></label></section>
        <section className="rounded-lg bg-muted/50 p-3"><h3 className="font-semibold">流程预览</h3>
          <p className="mt-1">案卷归档 → {reviewers.length > 1 ? "候选人员领取" : "分配审核人员"} → 人工决定</p>
          <p>{source === "report" ? "成立" : source === "payment_review" ? "提交结论" : "通过"} → {approve || "待选择处置"}</p>
          <p>{source === "report" ? "不成立 → 记录结论，结束举报" : source === "payment_review" ? "结论只作记录，订单与账务不因结论改变" : "驳回 → 保存原因并同步审核结果"}</p></section>
      </fieldset>
    </form><WriteFeedback command={command} />
  </WorkflowDialog>;
}

function ChangeVersion({ item, operation, close, saved }: { item: Row; operation: "publish" | "disable"; close: () => void; saved: () => void }) {
  const command = useCommand(saved), publish = operation === "publish", config = object(item.draft);
  return <WorkflowDialog title={publish ? "发布流程版本" : "停用流程"} onClose={close} busy={command.locked} footer={<Button disabled={command.locked}
    onClick={() => command.submit(workflowPath + "/" + encodeURIComponent(str(item.id)) + "/" + operation, { revision: item.revision })}>{publish ? "确认发布" : "确认停用"}</Button>}>
    <p>{str(config.name)} · {str(item.tenant_id)}</p>
    <p>{publish ? "新工单将使用此版本。已进入审核的工单保留原流程。" : "新工单将等待流程配置。已进入审核的工单继续使用原版本。"}</p>
    {publish && <dl className="grid gap-1 text-sm"><dt>审核人员</dt><dd>{strings(config.reviewers).join("、") || "未配置"}</dd>
      <dt>审核检查项</dt><dd>{readChecks(config).map(c => c.title + (c.required ? "（必填）" : "（选填）")).join("、") || "未配置"}</dd>
      <dt>通过或成立后的动作</dt><dd>{strings(config.actions).map(a => actionNames[a]).join(" / ") || "未配置"}</dd>
      <dt>处理时限</dt><dd>{typeof config.sla_hours === "number" ? config.sla_hours + " 小时" : "不限"}</dd></dl>}
    <WriteFeedback command={command} />
  </WorkflowDialog>;
}

function ConfigSummary({ item }: { item: Row }) {
  const version = Number(item.version);
  const [tab, setTab] = useState<"published" | "draft">(version ? "published" : "draft");
  const config = object(item[tab]), checks = readChecks(config);
  return <div className="grid gap-3 text-sm">
    <p className="text-muted-foreground">{sourceNames[str(item.source)]} · 租户 {str(item.tenant_id)}</p>
    <div className="flex flex-wrap gap-2" role="group" aria-label="流程版本">
      {version > 0 && <Button size="sm" variant={tab === "published" ? "default" : "outline"} aria-pressed={tab === "published"} onClick={() => setTab("published")}>已发布 v{version}</Button>}
      <Button size="sm" variant={tab === "draft" ? "default" : "outline"} aria-pressed={tab === "draft"} onClick={() => setTab("draft")}>当前草稿</Button>
    </div>
    <dl className="grid gap-3">
      <div><dt className="text-muted-foreground">流程名称</dt><dd>{str(config.name) || "—"}</dd></div>
      <div><dt className="text-muted-foreground">审核人员</dt><dd>{strings(config.reviewers).join("、") || "未配置"}</dd></div>
      <div><dt className="text-muted-foreground">审核检查项</dt><dd>{checks.length ? <ol className="list-decimal space-y-1 ps-5">{checks.map(check =>
        <li key={check.id}>{check.title}（{check.required ? "必填" : "选填"}）{check.description && <p className="text-muted-foreground">{check.description}</p>}</li>)}</ol> : "未配置"}</dd></div>
      <div><dt className="text-muted-foreground">处置动作</dt><dd>{strings(config.actions).map(action => actionNames[action] || action).join("、") || "未配置"}</dd></div>
      <div><dt className="text-muted-foreground">常用原因</dt><dd>{strings(config.reasons).join("、") || "未配置"}</dd></div>
      <div><dt className="text-muted-foreground">处理时限</dt><dd>{typeof config.sla_hours === "number" ? config.sla_hours + " 小时（自提交时起算）" : "不限"}</dd></div>
    </dl>
  </div>;
}

export function WorkflowPage({ initialDomain = "", initialSource = "", creditTenant = "", allowedSources, allowedReportActions, createTenant = "" }: { initialDomain?: string; initialSource?: string; creditTenant?: string; allowedSources?: string[]; allowedReportActions?: string[]; createTenant?: string }) {
  const [viewing, setViewing] = useState<Row>();
  const [scope, setScope] = useState(() => {
    if (Object.hasOwn(sourceNames, initialSource)) return "source:" + initialSource;
    return Object.hasOwn(domainNames, initialDomain) ? "domain:" + initialDomain : "";
  });
  const paging = useListPaging(scope);
  const [editing, setEditing] = useState<Row | "new">(), [change, setChange] = useState<{ item: Row; operation: "publish" | "disable" }>();
  const { page, error, refresh, loading } = useResource(apiPath(workflowPath, { cursor: paging.cursor, limit: paging.pageSize }));
  const items = rows(page?.items), canManage = page?.can_manage === true;
  const [scopeKind, selected] = scope.split(":");
  const visible = items.filter(row => (!creditTenant || selected !== "credit_grant" || row.tenant_id === creditTenant) &&
    (scopeKind === "source" ? row.source === selected : sourceMatchesDomain(str(row.source), selected)));
  const preferredSource = allowedSources?.length === 1 ? allowedSources[0]
    : scopeKind === "source" && Object.hasOwn(sourceNames, selected) && (!allowedSources || allowedSources.includes(selected))
      ? selected : allowedSources?.[0] || "";
  const saved = () => {
    toast.success(change ? change.operation === "publish" ? "流程版本已发布" : "流程已停用" : "流程草稿已保存");
    setChange(undefined); setEditing(undefined); refresh();
  };
  return <><ListPage
    pagination={page && <ListPagination page={paging.page} lastVisitedPage={paging.lastVisitedPage} onPageChange={paging.goToPage} pageSize={paging.pageSize} onPageSizeChange={paging.setPageSize}
        hasPrevious={paging.hasPrevious} onPrevious={paging.previous}
        hasNext={!!page.next_cursor} onNext={() => paging.next(str(page.next_cursor))}
        count={items.length} total={typeof page.total === "number" ? page.total : undefined} />}
    filters={<ListToolbar actions={canManage && <Button onClick={() => setEditing("new")}>新建流程</Button>} embedded refresh={refresh} loading={loading}>
      <FilterField label="本页流程分类">
        <SelectControl className={selectClass} value={scope} onValueChange={e => setScope(e)}><option value="">全部类型与来源</option>
          <optgroup label="工单类型">{Object.entries(domainNames).filter(([id]) => !allowedSources || allowedSources.some(source => sourceMatchesDomain(source, id))).map(([id, label]) => <option key={id} value={"domain:" + id}>{label}</option>)}</optgroup>
          <optgroup label="业务来源">{Object.entries(sourceNames).filter(([id]) => !allowedSources || allowedSources.includes(id)).map(([id, label]) => <option key={id} value={"source:" + id}>{label}</option>)}</optgroup>
        </SelectControl>
      </FilterField>
    </ListToolbar>}>
      {page && error && <ReadFeedback error={error} refresh={refresh} />}
    {!page ? <ReadFeedback error={error} refresh={refresh} /> :
      !items.length ? <ListEmpty title="暂无流程" description="发布流程后，新工单将按配置分配人员并执行审核结果。" /> : !visible.length ? <ListEmpty title="本页没有该分类的配置" description="可切换分类或翻页查看其他配置。" /> : <div className="grid min-w-0 gap-3 lg:grid-cols-2">{visible.map(row => {
        const draft = object(row.draft), published = object(row.published), hasDraft = JSON.stringify(draft) !== JSON.stringify(published);
        return <article key={str(row.id)} className="flex min-w-0 flex-col rounded-lg border"><div className="min-w-0 grow space-y-1.5 break-words p-3 sm:p-4">
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">{str(draft.name)} <Badge tone={row.enabled ? "success" : "neutral"}>{row.enabled ? "已启用" : Number(row.version) ? "已停用" : "草稿"}</Badge></h2>
          <p className="mt-1 text-sm text-muted-foreground">{sourceNames[str(row.source)]} · 租户 {str(row.tenant_id)} · {Number(row.version) ? "已发布 v" + str(row.version) : "未发布"}</p>
          <p className="mt-2 text-sm">{strings(draft.reviewers).join("、") || "未配置人员"} · {strings(draft.actions).map(a => actionNames[a]).join(" / ") || "未配置处置"}</p>
        </div><div className="flex flex-wrap items-center gap-2 border-t px-3 py-2 sm:px-4"><Button size="sm" variant="outline" onClick={() => setViewing(row)}>查看配置</Button>{canManage && <><Button size="sm" variant="outline" onClick={() => setEditing(row)}>编辑草稿</Button>
          <Button size="sm" disabled={!!row.enabled && !hasDraft} onClick={() => setChange({ item: row, operation: "publish" })}>发布版本</Button>
          <Button size="sm" variant="outline" disabled={!row.enabled} onClick={() => setChange({ item: row, operation: "disable" })}>停用</Button></>}</div></article>;
      })}</div>}
    </ListPage>
    {viewing && <WorkflowDialog title="查看流程配置" onClose={() => setViewing(undefined)} wide><ConfigSummary item={viewing} /></WorkflowDialog>}
    {editing && <Editor allowedReportActions={allowedReportActions} explicitTenant={!!createTenant} allowedSources={allowedSources} item={editing === "new" ? undefined : editing} actor={str(page?.actor_id)} preferredSource={preferredSource} tenantDefault={createTenant || str(page?.actor_tenant_id || (selected === "credit_grant" && creditTenant) || page?.create_tenant_id)} canSuspend={page?.can_suspend === true} close={() => setEditing(undefined)} saved={saved} />}
    {change && <ChangeVersion {...change} close={() => setChange(undefined)} saved={saved} />}</>;
}
