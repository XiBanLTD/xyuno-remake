import { Checkbox } from '@/components/ui/checkbox'
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { object, rows, str, type Row } from "../../infra/api";
import { WorkflowDialog } from "./dialog";
import { date, WriteFeedback, useCommand } from "./shared";

export type Check = { id: string; title: string; description: string; required: boolean };
export const readChecks = (config: Row): Check[] => rows(config.checks).map(c => ({
  id: str(c.id), title: str(c.title), description: str(c.description), required: c.required === true,
}));
export function defaultChecks(source: string): Check[] {
  const definitions = source === "report" ? [
    ["target", "核对举报对象", "对照提交时的目标和归属账号。"],
    ["evidence", "核对举报证据", "判断现有材料能否支持举报理由。"],
  ] : source === "credit_grant" ? [
    ["account", "核对目标账号", "核对租户、账号和申请人。"],
    ["amount", "核对积分和原因", "确认本次申请的积分数量和发放理由。"],
  ] : source === "creator_settlement" ? [
    ["request", "核对申请内容", "核对结算日、作者、作品与冲正前后金额，确认原因合理。"],
    ["effect", "确认影响", "批准后整日重算并写入差额，只改作者的电池包，不退款、不扣回读者电量。"],
  ] : source === "notice_grant" ? [
    ["content", "核对通知内容", "阅读标题与正文，确认没有不当信息。"],
    ["reward", "核对奖励与受众", "确认奖励类型、数量、截止时间与受众人数合理，奖励在批准后才可领取。"],
  ] : source === "payment_review" ? [
    ["facts", "核对待核事实", "对照渠道、订单号、交易号与金额，确认证据与订单一致或不一致的原因。"],
    ["channel", "在商户后台核实", "到商户后台核对该交易的实际状态，再填写结论。"],
  ] : source === "support" ? [
    ["request", "核对用户诉求", "阅读工单主题和用户提交的事项。"],
    ["conversation", "核对对话材料", "核对本轮客服对话与附件。"],
  ] : source === "creator" ? [
    ["applicant", "核对申请人", "核对本轮申请的账号与申请信息。"],
    ["statement", "核对申请说明", "阅读申请说明，判断是否符合创作者资格要求。"],
  ] : [
    ["content", "核对文字内容", "查看本轮提供的文字，核对内容与审核要求。"],
    ["images", "核对图片材料", "查看所有已提供的图片。未提供图片时，核实材料栏显示“未提供”后确认。"],
    ["result", source === "publication" ? "核对送审作品" : "核对生成结果", source === "publication" ? "核对本轮作品快照和待发布内容。" : "对照用户输入和本轮待发放结果。"],
  ];
  return definitions.map(([id, title, description]) => ({ id, title, description, required: true }));
}

export function CheckEditor({ checks, set }: { checks: Check[]; set: (v: Check[]) => void }) {
  const [expanded, expand] = useState<string>();
  function update(id: string, values: Partial<Check>) {
    set(checks.map(check => check.id === id ? { ...check, ...values } : check));
  }
  return <section className="grid gap-2 rounded-lg border p-3"><header className="flex items-center justify-between gap-2">
    <h3 className="font-semibold">审核检查项</h3><Button type="button" variant="outline" size="sm" disabled={checks.length >= 30} onClick={() => {
      const id = crypto.randomUUID(); set([...checks, { id, title: "", description: "", required: true }]); expand(id);
    }}>添加检查项</Button></header>
    {checks.map(check => <div key={check.id} className="rounded-md bg-muted/40 px-3 py-2">
      <button type="button" className="flex w-full items-center justify-between gap-2 text-start text-sm" aria-expanded={expanded === check.id}
        onClick={() => expand(expanded === check.id ? undefined : check.id)}><span>{check.title || "未命名检查项"}</span><span className="shrink-0 text-xs text-muted-foreground">{check.required ? "必填" : "选填"}</span></button>
      {expanded === check.id && <div className="mt-2 grid gap-2">
        <label className="admin-form-field"><span className="font-medium">检查项名称</span><span className="admin-form-control grid gap-1.5"><Input maxLength={80} value={check.title} onChange={e => update(check.id, { title: e.target.value })} /></span></label>
        <label className="admin-form-field"><span className="font-medium">检查说明</span><span className="admin-form-control grid gap-1.5"><Textarea maxLength={500} value={check.description} onChange={e => update(check.id, { description: e.target.value })} /></span></label>
        <div className="flex items-center justify-between"><label className="flex items-center gap-2"><Checkbox  checked={check.required} onCheckedChange={e => update(check.id, { required: (e === true) })} />必填</label>
          <Button type="button" variant="ghost" size="sm" onClick={() => set(checks.filter(c => c.id !== check.id))}>移除检查项</Button></div>
      </div>}</div>)}
  </section>;
}

export function orderChecks(order: Row) {
  const latest = new Map(rows(order.history).filter(entry => ["check", "check_issue", "check_resolved"].includes(str(entry.event))).map(entry => [str(entry.check_id), entry]));
  return readChecks(object(order.config)).map(item => {
    const result = latest.get(item.id), hasIssue = result?.event === "check_issue";
    return { ...item, confirmation: hasIssue ? undefined : result, issue: hasIssue ? result : undefined };
  });
}
const turnMs = 560;
const tickMs = 160;
const wait = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));

export function useCheckConfirmation(apply: (order: Row) => void, source?: string) {
  const [checkId, setCheckId] = useState("");
  const [showTick, setShowTick] = useState(false);
  const turnEndsAt = useRef(0);
  function startTurn() {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    turnEndsAt.current = reduced ? 0 : performance.now() + turnMs;
  }
  const command = useCommand(async order => {
    if (turnEndsAt.current) {
      const remaining = turnEndsAt.current - performance.now();
      if (remaining > 0) await wait(remaining);
      setShowTick(true);
      await wait(tickMs);
    }
    apply(order);
    setShowTick(false);
  }, source);
  return {
    ...command, checkId, showTick, apply,
    confirm(order: Row, itemId: string) {
      if (command.locked) return;
      setCheckId(itemId);
      startTurn();
      command.submit("product/work-orders/" + encodeURIComponent(str(order.id)) + "/check", { revision: order.revision, check_id: itemId });
    },
    retry() { startTurn(); command.retry(); },
  };
}

function IssueDialog({ order, item, close, saved }: { order: Row; item: Check; close: () => void; saved: (result: Row) => void }) {
  const [reason, setReason] = useState("");
  const command = useCommand(saved);
  return <WorkflowDialog title="发现问题" dirty={!!reason.trim()} busy={command.locked} onClose={close}
    footer={<Button type="submit" form="record-check-issue" disabled={command.locked || !reason.trim()}>记录问题</Button>}>
    <form id="record-check-issue" className="grid gap-3 text-sm" onSubmit={event => {
      event.preventDefault();
      if (!reason.trim() || command.locked) return;
      command.submit("product/work-orders/" + encodeURIComponent(str(order.id)) + "/check",
        { revision: order.revision, check_id: item.id, outcome: "issue", reason: reason.trim() });
    }}><p>{item.title}</p><label className="admin-form-field"><span className="font-medium">问题说明（必填）</span><span className="admin-form-control grid gap-1.5"><Textarea autoFocus required maxLength={500} disabled={command.locked} value={reason} onChange={e => setReason(e.target.value)} />
    </span></label></form><WriteFeedback command={command} />
  </WorkflowDialog>;
}

export function OrderChecklist({ order, command, canConfirm }: { order: Row; command: ReturnType<typeof useCheckConfirmation>; canConfirm: boolean }) {
  const checks = orderChecks(order);
  const current = ["available", "assigned"].includes(str(order.state)) ? (checks.find(c => !c.confirmation && !c.issue) ?? checks.find(c => c.issue))?.id : undefined;
  const [selected, select] = useState<string>();
  const [issueItem, setIssueItem] = useState<Check>();
  if (!checks.length) return null;
  const activeCheck = command.busy ? command.checkId : undefined;
  const opened = activeCheck ?? selected ?? (command.error ? command.checkId : current), done = checks.filter(c => c.confirmation).length;
  return <section aria-label="审核检查清单" className="rounded-xl border bg-card p-4">
    <header className="mb-3 flex items-center justify-between gap-3"><h2 className="font-semibold">审核检查清单</h2>
      <span role="status" aria-label="已确认检查项" className="text-sm tabular-nums text-muted-foreground">{done} / {checks.length}</span></header>
    <ol>{checks.map((item, index) => {
      const active = activeCheck === item.id;
      const spinning = active && !command.showTick;
      const confirmed = !!item.confirmation || (active && command.showTick), isCurrent = current === item.id, expanded = opened === item.id;
      return <li key={item.id} className="relative pb-1 ps-8 last:pb-0">
        {index < checks.length - 1 && <span aria-hidden className={'absolute inset-s-[9px] top-5 bottom-[-8px] w-0.5 ' + (confirmed ? 'bg-sky-400' : 'bg-border')} />}
        <span aria-hidden className={'absolute start-0 top-2 grid size-5 place-items-center rounded-full border-2 ' +
          (spinning ? 'border-sky-500/25 border-t-sky-500 bg-card motion-safe:animate-spin motion-safe:[animation-iteration-count:1]' : confirmed ? 'border-sky-100 bg-sky-100 text-sky-700 dark:border-sky-950 dark:bg-sky-950 dark:text-sky-300' : item.issue ? 'border-destructive bg-destructive/10' : isCurrent ? 'border-sky-500 bg-card' : 'border-border bg-card')} style={spinning ? { animationDuration: turnMs + 'ms' } : undefined}>
          {confirmed && <svg className={active ? "motion-safe:animate-in motion-safe:zoom-in-50 motion-safe:fade-in" : undefined} width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            {/* IconMCP, generic/check. */}<path d="M2.75 8.5 L6.25 12 L13.25 4.5" /></svg>}
        </span>
        <button type="button" className="flex min-h-9 w-full items-center justify-between gap-2 text-start text-sm" aria-expanded={expanded} disabled={command.busy}
          onClick={() => select(expanded ? "" : item.id)}><span className="font-medium">{item.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{spinning ? "确认中" : confirmed ? "已确认" : item.issue ? "有问题" : isCurrent ? "当前项" : item.required ? "待确认" : "选填"}</span></button>
        {expanded && <div className="grid gap-2 pb-3 text-sm">
          {item.description && <p className="whitespace-pre-wrap break-words text-muted-foreground">{item.description}</p>}
          {item.confirmation && <p className="text-xs text-muted-foreground">{str(item.confirmation?.actor)} · {date(item.confirmation?.at)}</p>}
          {item.issue && <p className="whitespace-pre-wrap break-words text-destructive">问题说明：{str(item.issue.reason)}</p>}
          <div className="flex flex-wrap gap-2">{canConfirm && <Button size="sm" className="justify-self-start" disabled={command.locked || confirmed || order.state !== "assigned"} onClick={() => {
            select(undefined);
            command.confirm(order, item.id);
          }}>{spinning ? "确认中…" : item.issue ? "重新核对并通过" : done === checks.length - 1 ? "确认最后一项" : "确认并下一步"}</Button>}
            {canConfirm && <Button variant="outline" size="sm" disabled={command.locked || !!item.issue || order.state !== "assigned"} onClick={() => setIssueItem(item)}>发现问题</Button>}</div>
        </div>}
      </li>;
    })}</ol><WriteFeedback command={command} />
    {issueItem && <IssueDialog order={order} item={issueItem} close={() => setIssueItem(undefined)} saved={result => {
      command.apply(result); select(undefined); setIssueItem(undefined);
    }} />}</section>;
}
