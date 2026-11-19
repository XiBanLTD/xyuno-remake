import { useState } from "react";
import { WorkflowDialog } from "./dialog";
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ReviewerPicker } from "./reviewers";
import { object, rows, str, type Row } from "../api";
import { ListEmpty, ListPageHeader, ListPanel } from "../list-layout";
import { actionNames, canonicalSet, Paging, ReadFeedback, selectClass, sourceNames, strings, useCommand, useResource, WriteFeedback } from "./shared";

import { CheckEditor, defaultChecks, readChecks } from "./checklist";

const workflowPath = "product/workflows";
const reportActions = ["none", "hide", "suspend", "hide_suspend", "reject_review"];
const initialActions = (source: string) => source === "generation" ? ["release"] : source === "publication" ? ["publish"] : ["hide"];
function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter(v => v !== value) : [...values, value];
}

function Editor({ item, actor, tenantDefault, canSuspend, close, saved }: {
  item?: Row; actor: string; tenantDefault: string; canSuspend: boolean; close: () => void; saved: () => void;
}) {
  const base = object(item?.draft), startSource = str(item?.source) || "generation";
  const [source, setSource] = useState(startSource), [tenant, setTenant] = useState(str(item?.tenant_id) || tenantDefault);
  const [name, setName] = useState(str(base.name) || sourceNames[startSource]), [reviewers, setReviewers] = useState(strings(base.reviewers));
  const [actions, setActions] = useState(item ? strings(base.actions) : initialActions(startSource)), [reasonText, setReasonText] = useState(strings(base.reasons).join("\n"));
  const initialChecks = item ? readChecks(base) : defaultChecks(startSource);
  const [checks, setChecks] = useState(initialChecks);
  const config = { checks: checks.map(c => ({ ...c, title: c.title.trim(), description: c.description.trim() })), name: name.trim(), reviewers: canonicalSet(reviewers), actions: canonicalSet(actions), reasons: [...new Set(reasonText.split("\n").map(r => r.trim()).filter(Boolean))] };
  const initial = { checks: initialChecks, name: str(base.name) || sourceNames[startSource], reviewers: canonicalSet(strings(base.reviewers)), actions: canonicalSet(item ? strings(base.actions) : initialActions(startSource)), reasons: strings(base.reasons) };
  const dirty = tenant.trim() !== (str(item?.tenant_id) || tenantDefault) || source !== startSource || JSON.stringify(initial) !== JSON.stringify(config);
  const command = useCommand(saved);
  const changeSource = (value: string) => {
    if (name === sourceNames[source]) setName(sourceNames[value]);
    if (JSON.stringify(checks) === JSON.stringify(defaultChecks(source))) setChecks(defaultChecks(value));
    setSource(value); setActions(initialActions(value));
  };
  const approve = actions.map(a => actionNames[a]).join(" / ");
  return <WorkflowDialog title={item ? "编辑流程草稿" : "新建流程"} dirty={dirty} busy={command.locked} onClose={close} wide
    footer={<Button type="submit" form="workflow-editor" disabled={command.locked || checks.some(c => !c.title.trim()) || (!!item && !dirty)}>保存草稿</Button>}>
    <form id="workflow-editor" onSubmit={e => {
      e.preventDefault();
      if (!config.name || !tenant.trim() || checks.some(c => !c.title.trim())) return;
      const path = item ? workflowPath + "/" + encodeURIComponent(str(item.id)) + "/draft" : workflowPath;
      command.submit(path, item ? { revision: item.revision, config } : { tenant_id: tenant.trim(), domain: source === "report" ? "report" : "review", source, config });
    }}>
      <fieldset disabled={command.locked} className="grid gap-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-2"><label className="grid gap-1">来源业务<select className={selectClass} disabled={!!item} value={source} onChange={e => changeSource(e.target.value)}>
          {Object.entries(sourceNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="grid gap-1">适用租户<Input required disabled={!!item || !!tenantDefault} value={tenant} onChange={e => setTenant(e.target.value)} /></label></div>
        <label className="grid gap-1">流程名称<Input required maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
        <section className="grid gap-2 rounded-lg border p-3"><h3 className="font-semibold">审核人员</h3>
          <ReviewerPicker selected={reviewers} set={setReviewers} actor={actor} tenant={tenant.trim()} />
          <p className="text-xs text-muted-foreground">{reviewers.length === 1 ? "新工单将直接分配给此人。" : "选择多人后，由其中一人领取工单。"}</p></section>
        <CheckEditor checks={checks} set={setChecks} />
        <section className="grid gap-2 rounded-lg border p-3"><h3 className="font-semibold">{source === "report" ? "举报成立后的可选处置" : "审核通过后的动作"}</h3>
          {source === "report" ? reportActions.map(a => <label key={a} className="flex items-center gap-2"><input type="checkbox" checked={actions.includes(a)}
            disabled={a.includes("suspend") && !canSuspend} onChange={() => setActions(toggle(actions, a))} />{actionNames[a]}</label>) : <p>{approve}</p>}
          <label className="mt-1 grid gap-1">快捷原因（每行一条）<Textarea value={reasonText} onChange={e => setReasonText(e.target.value)} /></label></section>
        <section className="rounded-lg bg-muted/50 p-3"><h3 className="font-semibold">流程预览</h3>
          <p className="mt-1">案卷归档 → {reviewers.length > 1 ? "候选人员领取" : "分配审核人员"} → 人工决定</p>
          <p>{source === "report" ? "成立" : "通过"} → {approve || "待选择处置"}</p>
          <p>{source === "report" ? "不成立 → 记录结论，结束举报" : "驳回 → 保存原因并同步审核结果"}</p></section>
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
      <dt>通过或成立后的动作</dt><dd>{strings(config.actions).map(a => actionNames[a]).join(" / ") || "未配置"}</dd></dl>}
    <WriteFeedback command={command} />
  </WorkflowDialog>;
}

export function WorkflowPage() {
  const [cursors, setCursors] = useState([""]), [editing, setEditing] = useState<Row | "new">(), [change, setChange] = useState<{ item: Row; operation: "publish" | "disable" }>();
  const { page, error, refresh } = useResource(workflowPath + "?" + new URLSearchParams({ cursor: cursors.at(-1)!, limit: "25" }));
  const items = rows(page?.items), canManage = page?.can_manage === true;
  const saved = () => { setChange(undefined); setEditing(undefined); refresh(); };
  return <><ListPageHeader title="流程配置" actions={<>{canManage && <Button onClick={() => setEditing("new")}>新建流程</Button>}<Button variant="outline" onClick={refresh}>刷新</Button></>} />
    <ListPanel>{!page ? <ReadFeedback error={error} refresh={refresh} /> : <>
      {!items.length ? <ListEmpty title="暂无流程" description="发布流程后，新工单将按配置分配人员并执行审核结果。" /> : items.map(row => {
        const draft = object(row.draft), published = object(row.published), hasDraft = JSON.stringify(draft) !== JSON.stringify(published);
        return <article key={str(row.id)} className="flex flex-wrap items-center gap-3 rounded-lg border p-4"><div className="min-w-0 grow">
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">{str(draft.name)} <Badge>{row.enabled ? "已启用" : Number(row.version) ? "已停用" : "草稿"}</Badge></h2>
          <p className="mt-1 text-sm text-muted-foreground">{sourceNames[str(row.source)]} · 租户 {str(row.tenant_id)} · {Number(row.version) ? "已发布 v" + str(row.version) : "未发布"}</p>
          <p className="mt-2 text-sm">{strings(draft.reviewers).join("、") || "未配置人员"} · {strings(draft.actions).map(a => actionNames[a]).join(" / ") || "未配置处置"}</p>
        </div>{canManage && <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => setEditing(row)}>编辑草稿</Button>
          {(!row.enabled || hasDraft) && <Button size="sm" onClick={() => setChange({ item: row, operation: "publish" })}>发布版本</Button>}
          {!!row.enabled && <Button size="sm" variant="outline" onClick={() => setChange({ item: row, operation: "disable" })}>停用</Button>}</div>}</article>;
      })}
      <Paging count={items.length} cursors={cursors} set={setCursors} next={page.next_cursor} /></>}</ListPanel>
    {editing && <Editor item={editing === "new" ? undefined : editing} actor={str(page?.actor_id)} tenantDefault={str(page?.actor_tenant_id)} canSuspend={page?.can_suspend === true} close={() => setEditing(undefined)} saved={saved} />}
    {change && <ChangeVersion {...change} close={() => setChange(undefined)} saved={saved} />}</>;
}
