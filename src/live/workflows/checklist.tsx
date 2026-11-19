import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { object, rows, str, type Row } from "../api";
import { date, WriteFeedback, type useCommand } from "./shared";
import { Evidence } from "./evidence";

export type Check = { id: string; title: string; description: string; required: boolean };
export const readChecks = (config: Row): Check[] => rows(config.checks).map(c => ({
  id: str(c.id), title: str(c.title), description: str(c.description), required: c.required === true,
}));
export function defaultChecks(source: string): Check[] {
  const definitions = source === "report" ? [
    ["target", "核对举报对象", "对照提交时的目标和归属账号。"],
    ["evidence", "核对举报证据", "判断现有材料能否支持举报理由。"],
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
        <label className="grid gap-1">检查项名称<Input maxLength={80} value={check.title} onChange={e => update(check.id, { title: e.target.value })} /></label>
        <label className="grid gap-1">检查说明<Textarea maxLength={500} value={check.description} onChange={e => update(check.id, { description: e.target.value })} /></label>
        <div className="flex items-center justify-between"><label className="flex items-center gap-2"><input type="checkbox" checked={check.required} onChange={e => update(check.id, { required: e.target.checked })} />必填</label>
          <Button type="button" variant="ghost" size="sm" onClick={() => set(checks.filter(c => c.id !== check.id))}>移除检查项</Button></div>
      </div>}</div>)}
  </section>;
}

export function orderChecks(order: Row) {
  const confirmed = new Map(rows(order.history).filter(entry => entry.event === "check").map(entry => [str(entry.check_id), entry]));
  return readChecks(object(order.config)).map(item => ({ ...item, confirmation: confirmed.get(item.id) }));
}
export function OrderChecklist({ order, command, canConfirm }: { order: Row; command: ReturnType<typeof useCommand>; canConfirm: boolean }) {
  const checks = orderChecks(order);
  const current = ["available", "assigned"].includes(str(order.state)) ? checks.find(c => !c.confirmation)?.id : undefined;
  const [material, showMaterial] = useState<string>();
  const [selected, select] = useState<string>();
  if (!checks.length) return null;
  const opened = selected ?? current, done = checks.filter(c => c.confirmation).length;
  return <section aria-label="审核检查清单" className="rounded-xl border bg-card p-4">
    <header className="mb-3 flex items-center justify-between gap-3"><h2 className="font-semibold">审核检查清单</h2>
      <span role="status" aria-label="已确认检查项" className="text-sm tabular-nums text-muted-foreground">{done} / {checks.length}</span></header>
    <ol>{checks.map((item, index) => {
      const confirmed = !!item.confirmation, isCurrent = current === item.id, expanded = opened === item.id;
      return <li key={item.id} className="relative pb-1 ps-8 last:pb-0">
        {index < checks.length - 1 && <span aria-hidden className={'absolute inset-s-[9px] top-5 bottom-[-8px] w-0.5 ' + (confirmed ? 'bg-sky-400' : 'bg-border')} />}
        <span aria-hidden className={'absolute start-0 top-2 grid size-5 place-items-center rounded-full border-2 ' +
          (confirmed ? 'border-sky-100 bg-sky-100 text-sky-700 dark:border-sky-950 dark:bg-sky-950 dark:text-sky-300' : isCurrent ? 'border-sky-500 bg-card' : 'border-border bg-card')}>
          {confirmed && <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            {/* IconMCP, generic/check. */}<path d="M2.75 8.5 L6.25 12 L13.25 4.5" /></svg>}
        </span>
        <button type="button" className="flex min-h-9 w-full items-center justify-between gap-2 text-start text-sm" aria-expanded={expanded}
          onClick={() => select(expanded ? "" : item.id)}><span className="font-medium">{item.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{confirmed ? "已确认" : isCurrent ? "当前项" : item.required ? "待确认" : "选填"}</span></button>
        {expanded && <div className="grid gap-2 pb-3 text-sm">
          {item.description && <p className="whitespace-pre-wrap break-words text-muted-foreground">{item.description}</p>}
          {confirmed && <p className="text-xs text-muted-foreground">{str(item.confirmation?.actor)} · {date(item.confirmation?.at)}</p>}
          <button type="button" className="justify-self-start text-primary underline-offset-4 hover:underline" aria-expanded={material === item.id}
            onClick={() => showMaterial(material === item.id ? undefined : item.id)}>{material === item.id ? "收起送审材料" : "查看送审材料"}</button>
          {material === item.id && <Evidence order={order} />}
          {!confirmed && canConfirm && <Button size="sm" className="justify-self-start" disabled={command.locked} onClick={() => {
            select(undefined);
            command.submit("product/work-orders/" + encodeURIComponent(str(order.id)) + "/check", { revision: order.revision, check_id: item.id });
          }}>确认此项</Button>}
        </div>}
      </li>;
    })}</ol><WriteFeedback command={command} /></section>;
}
