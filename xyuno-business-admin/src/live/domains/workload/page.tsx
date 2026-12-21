import { SelectControl } from "@xinyuzhou/admin-ui";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ListEmpty, ListIcon } from "../../shared/lists/list-layout";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { MetricHelp, MetricLabel } from "../../shared/metrics/metric-help";
import { useQuery } from "../../infra/query";
import { apiPath } from "../../infra/api";
import { sourceNames, ReadFeedback, selectClass, useResource } from "../workflows/shared";
import { useAdminDirectory, roleName, type Member } from "./directory";
import { PersonDrawer } from "./drawer";
import {
  addDays, change, dayLabel, formatDuration, formatHours, formatWait, heatLevel, idle, isWeekend, matchesQuery, metricValue,
  parseWorkload, previousRange, resolveRange, shanghaiToday, shiftRange, sortPeople, spanOf, spans, stale, waitHours, weekday,
  rangeQuery, workloadPath, type Metric, type Person, type SortKey, type Workload,
} from "./model";
const heat = ["", "bg-primary/10", "bg-primary/25", "bg-primary/45", "bg-primary/70 text-primary-foreground"];
const directoryNotice = "workload-directory";
const panel = "min-w-0 rounded-xl border bg-card text-card-foreground";
const activeHelp = "估算值，不是打卡工时：本人相邻两次操作间隔不超过 15 分钟视为连续处理，每段末尾另加 5 分钟，按北京时间分日累计。阅读材料但未操作的时间不计入。";
const sortKeys: SortKey[] = ["name", "total", "decided", "holding", "duration"];
function WorkloadHelp({ label, children }: { label: string; children: ReactNode }) {
  return <MetricHelp label={label} marker="!" description={children} />;
}
function parseSort(value: string | undefined): { key: SortKey; direction: 1 | -1 } {
  const [key, dir] = (value ?? "").split(":");
  return sortKeys.includes(key as SortKey) ? { key: key as SortKey, direction: dir === "asc" ? 1 : -1 } : { key: "total", direction: -1 };
}
function Avatar({ id, label }: { id: string; label: string }) {
  const hue = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
  return <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold text-white"
    style={{ background: `hsl(${hue} 38% 42%)` }}>{label.slice(-2)}</span>;
}
function Tags({ person, member }: { person: Person; member?: Member }) {
  return <>
    {member?.disabled && <span className="rounded-full border bg-muted px-1.5 text-[11px] font-normal text-muted-foreground">已停用</span>}
    {idle(person) && <span className="rounded-full border border-dashed px-1.5 text-[11px] font-normal text-muted-foreground">无操作</span>}
  </>;
}
const personMeta = (member?: Member) => member ? [roleName(member.role), member.tenant].filter(Boolean).join(" · ") : "";
function Cards({ current, previous, loading }: { current?: Workload; previous?: Workload; loading: boolean }) {
  if (!current) return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-busy={loading}>
    {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>;
  const t = current.totals, p = previous?.totals, rejected = current.people.reduce((n, x) => n + x.conclusions.rejected, 0);
  const issues = current.people.reduce((n, x) => n + x.check_issues, 0);
  const oldest = waitHours(t.oldest_holding_since);
  const delta = (value: number | null, before: number | null | undefined, lowerIsBetter = false) => {
    if (value == null || before == null) return null;
    const pct = change(value, before);
    if (pct == null || pct === 0) return null;
    const good = lowerIsBetter ? pct < 0 : pct > 0;
    return <span className={good ? "text-success" : "text-destructive"}>{pct > 0 ? "↑" : "↓"} {Math.abs(pct)}%</span>;
  };
  const cards = [
    { label: "处理量", value: t.handled, note: <>{delta(t.handled, p?.handled)} {p && <span>较上一周期（{p.handled}）</span>}</>,
      help: "范围内本人检查或提交决定的工单数，同一工单每人每天计一次。" },
    { label: "已决定", value: t.decided, note: t.decided ? `驳回 ${Math.round(rejected / t.decided * 100)}% · 检查项问题 ${issues}` : "—",
      help: "范围内提交审核决定的工单数。" },
    { label: "当前持有", value: t.holding, note: t.holding ? <>等待最久 <strong className={stale(oldest) ? "text-warning" : "text-foreground"}>{formatWait(oldest)}</strong></> : "—",
      help: "当前轮次已分配、尚未处理完的工单，不随日期范围变化。" },
    { label: "处理用时中位数", value: formatDuration(t.duration_median_seconds),
      note: <>{delta(t.duration_median_seconds, p?.duration_median_seconds, true)} {p?.duration_median_seconds != null && "较上一周期"}</>,
      help: "从工单交到本人手上到本人提交决定的时长，只统计范围内已决定的工单。包含等待与离线时间。" },
    { label: "执行异常", value: t.exception, alert: t.exception > 0, note: t.exception ? "结果待核实或执行失败" : "无待核实的执行结果",
      help: "本人决定后执行失败或结果未知的工单，仅作提示，不计入处理量。" },
  ];
  return <dl aria-label="工作量汇总" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
    {cards.map(c => <div key={c.label} className={cn(panel, "px-4 py-3", c.alert && "border-destructive/40")}>
      <dt className="text-sm text-muted-foreground"><MetricLabel label={c.label} description={c.help} /></dt>
      <dd className={cn("mt-1 text-2xl font-semibold tabular-nums", c.alert && "text-destructive")}>{c.value}</dd>
      <dd className="mt-0.5 text-xs text-muted-foreground">{c.note}</dd>
    </div>)}
  </dl>;
}
function HeadCell({ label, id, sort, onSort, className, style }: { label: string; id: SortKey; sort: { key: SortKey; direction: 1 | -1 }; onSort: (key: SortKey) => void; className?: string; style?: CSSProperties }) {
  const on = sort.key === id;
  return <th scope="col" aria-sort={on ? (sort.direction === 1 ? "ascending" : "descending") : "none"} className={className} style={style}>
    <button type="button" onClick={() => onSort(id)} className="inline-flex items-center gap-1 rounded px-1 hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">
      {label}<span aria-hidden="true">{on ? (sort.direction === 1 ? "↑" : "↓") : ""}</span></button></th>;
}
// Day columns zoom relative to the width that fits the panel; person and summary columns stay pinned at both edges.
const zoomSteps = [1, 1.5, 2, 3, 4];
const rem = 16, minDay = 3.5 * rem, personWidth = 11 * rem, summaryWidths = [4, 3, 3, 4.5].map(w => w * rem);
const summaryWidth = summaryWidths.reduce((a, b) => a + b, 0);
const summaryEnd = summaryWidths.map((_, i) => summaryWidths.slice(i + 1).reduce((a, b) => a + b, 0));
function useDragScroll(dayWidth: (width: number) => number, pan: (days: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number; id: number; moved: boolean } | null>(null);
  const suppress = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [view, setView] = useState({ width: 0, left: false, right: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setView(v => {
      const next = { width: el.clientWidth, left: el.scrollLeft > 1, right: el.scrollLeft < max - 1 };
      return v.width === next.width && v.left === next.left && v.right === next.right ? v : next;
    });
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  const scrollable = view.left || view.right;
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || e.button !== 0 || !ref.current) return;
    suppress.current = false;
    drag.current = { x: e.clientX, left: ref.current.scrollLeft, id: e.pointerId, moved: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current, el = ref.current;
    if (!d || !el || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 5) return;
    if (!d.moved) { d.moved = true; el.setPointerCapture(e.pointerId); setDragging(true); }
    if (scrollable) el.scrollLeft = d.left - dx;
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    // A drag ends with a click on whatever row is under the pointer; swallow it so panning does not open the drawer.
    suppress.current = d.moved;
    if (d.moved && !scrollable && e.type !== "pointercancel") {
      const days = Math.round((d.x - e.clientX) / dayWidth(ref.current!.clientWidth));
      if (days) pan(days);
    }
    if (ref.current?.hasPointerCapture(e.pointerId)) ref.current.releasePointerCapture(e.pointerId);
    drag.current = null; setDragging(false);
  };
  const onClickCapture = (e: MouseEvent) => { if (suppress.current) { e.preventDefault(); e.stopPropagation(); suppress.current = false; } };
  return { ref, dragging, view, scrollable, measure,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onClickCapture, onScroll: measure } };
}
function EdgeButton({ side, onClick }: { side: "left" | "right"; onClick: () => void }) {
  const left = side === "left";
  return <div aria-hidden="true" className={cn("pointer-events-none absolute inset-y-0 z-20 flex w-10 items-center",
    left ? "justify-start bg-gradient-to-r" : "justify-end bg-gradient-to-l", "from-card to-transparent")}
    style={left ? { left: personWidth } : { right: summaryWidth }}>
    <button type="button" tabIndex={-1} onClick={onClick} onPointerDown={e => e.stopPropagation()}
      className="pointer-events-auto mx-1 grid size-7 cursor-pointer place-items-center rounded-full border bg-background/90 text-muted-foreground shadow-sm hover:text-foreground">
      {left ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}</button>
  </div>;
}
function MatrixTable({ days, people, metric, sort, onSort, members, open, selected, zoom, setZoom, pan }: {
  days: Workload["days"]; people: Person[]; metric: Metric; sort: { key: SortKey; direction: 1 | -1 }; onSort: (key: SortKey) => void;
  label: (id: string) => string; members: Map<string, Member>; open: (id: string) => void; selected: string;
  zoom: number; setZoom: (update: (z: number) => number) => void; pan: (days: number) => void;
}) {
  const today = shanghaiToday();
  const { ref, dragging, view, scrollable, measure, handlers } = useDragScroll(
    width => Math.max(minDay, (width - personWidth - summaryWidth) / days.length) * zoomSteps[zoom], pan);
  const fit = view.width ? (view.width - personWidth - summaryWidth) / days.length : minDay;
  const dayWidth = Math.max(minDay, fit) * zoomSteps[zoom];
  const tableWidth = personWidth + days.length * dayWidth + summaryWidth;
  // Ctrl/⌘ + wheel zooms the day columns; React wheel listeners are passive, so attach directly to cancel page zoom.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom(z => z + (e.deltaY < 0 ? 1 : -1));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [ref, setZoom]);
  // Zooming keeps the date at the middle of the visible day area in place.
  const anchor = useRef<{ width: number; center: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current, before = anchor.current;
    if (!el) return;
    const visible = el.clientWidth - personWidth - summaryWidth;
    if (before && before.width !== dayWidth) el.scrollLeft = before.center / before.width * dayWidth - visible / 2;
    anchor.current = { width: dayWidth, center: el.scrollLeft + visible / 2 };
    measure();
  }, [dayWidth, ref, measure]);
  // A new range opens on its most recent days.
  const rangeKey = days.length ? days[0].day + days.length : "";
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) { el.scrollLeft = el.scrollWidth; measure(); }
  }, [rangeKey, ref, measure]);
  const step = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * Math.max(dayWidth, ref.current.clientWidth - personWidth - summaryWidth - dayWidth), behavior: "smooth" });
  const max = days.map((_, i) => Math.max(0, ...people.map(p => p.daily[i] ? metricValue(p.daily[i], metric) : 0)));
  const show = (value: number) => metric === "active" ? formatHours(value) : value ? String(value) : "";
  const total = (p: Person) => metric === "active" ? p.active_seconds : p.handled;
  const decided = people.reduce((n, p) => n + p.decided, 0), holding = people.reduce((n, p) => n + p.holding, 0);
  const durations = people.map(p => p.duration_median_seconds).filter((v): v is number => v != null).sort((a, b) => a - b);
  const pinEnd = (i: number) => ({ right: summaryEnd[i] });
  const rowPin = (on: boolean) => cn("sticky z-10 bg-card group-hover:bg-muted", on && "bg-muted");
  return <div><div className="relative">
    {view.left && <EdgeButton side="left" onClick={() => step(-1)} />}
    {view.right && <EdgeButton side="right" onClick={() => step(1)} />}
    <div ref={ref} {...handlers} tabIndex={0} aria-label="工作量表格，可左右拖动查看其他日期"
      onKeyDown={e => { if (e.target === e.currentTarget && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); if (scrollable) ref.current?.scrollBy({ left: (e.key === "ArrowLeft" ? -1 : 1) * dayWidth, behavior: "smooth" }); else pan(e.key === "ArrowLeft" ? -1 : 1); } }}
      className={cn("overflow-x-auto rounded-lg border-y overscroll-x-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary", "select-none", dragging ? "cursor-grabbing" : "cursor-grab")}>
    <table className="table-fixed border-separate border-spacing-0 text-sm" style={{ width: tableWidth }}>
      <caption className="sr-only">人员 × 日期工作量，{metric === "active" ? "活跃时长（估算）" : "处理量"}</caption>
      <colgroup><col style={{ width: personWidth }} />{days.map(d => <col key={d.day} style={{ width: dayWidth }} />)}
        {summaryWidths.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
      <thead><tr className="h-10 bg-muted text-sm">
        <HeadCell label="人员" id="name" sort={sort} onSort={onSort} className="sticky start-0 z-10 border-b border-e bg-muted px-2 py-2 text-start font-medium" />
        {days.map(d => <th key={d.day} scope="col" className={cn("border-b py-2 text-center font-medium", isWeekend(d.day) && "bg-muted/40", d.day === today && "bg-primary/10 text-primary")}>
          <span className="block text-[11px]">周{weekday(d.day)}</span><span className="block text-sm font-semibold text-foreground">{dayLabel(d.day)}</span></th>)}
        {([[metric === "active" ? "合计（估）" : "合计", "total"], ["决定", "decided"], ["持有", "holding"], ["用时中位", "duration"]] as const).map(([name, id], i) =>
          <HeadCell key={id} label={name} id={id} sort={sort} onSort={onSort} style={pinEnd(i)} className={cn("sticky z-10 border-b bg-muted px-1 py-2 text-center font-medium", i === 0 && "border-s")} />)}
      </tr></thead>
      <tbody>{people.map(p => {
        const member = members.get(p.admin_id), name = member?.label ?? p.admin_id, waited = waitHours(p.oldest_holding_since), on = selected === p.admin_id;
        return <tr key={p.admin_id} onClick={() => open(p.admin_id)} className={cn("group h-12 cursor-pointer hover:bg-muted/50", on && "bg-muted/60")}>
          <th scope="row" className={cn(rowPin(on), "start-0 border-b border-e px-3 py-2 text-start font-normal")}>
            <button type="button" onClick={e => { e.stopPropagation(); open(p.admin_id); }} aria-label={`查看 ${name} 的工作量明细`}
              className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded text-start focus-visible:outline-2 focus-visible:outline-primary">
              <Avatar id={p.admin_id} label={name} />
              <span className="grid min-w-0"><span className="flex min-w-0 items-center gap-1.5 font-medium"><span className="truncate">{name}</span><Tags person={p} member={member} /></span>
                <span className="truncate text-xs text-muted-foreground">{personMeta(member) || p.admin_id}</span></span>
            </button></th>
          {p.daily.map((d, i) => {
            const v = metricValue(d, metric);
            return <td key={d.day} className={cn("border-b py-2 text-center", isWeekend(d.day) && "bg-muted/40")}>
              {v ? <span className={cn("inline-grid h-6 min-w-9 place-items-center rounded-md px-1.5 text-xs font-semibold tabular-nums", heat[heatLevel(v, max[i])])}>{show(v)}</span>
                : <span aria-label="无" className="text-muted-foreground/50">·</span>}</td>;
          })}
          <td style={pinEnd(0)} className={cn(rowPin(on), "border-b border-s px-1 py-2 text-center font-semibold tabular-nums")}>{show(total(p)) || 0}</td>
          <td style={pinEnd(1)} className={cn(rowPin(on), "border-b px-1 py-2 text-center tabular-nums")}>{p.decided}</td>
          <td style={pinEnd(2)} className={cn(rowPin(on), "border-b px-1 py-2 text-center tabular-nums", stale(waited) && "font-medium text-warning")}
            title={p.holding && stale(waited) ? `最早一张已等待 ${formatWait(waited)}` : undefined}>{p.holding}{stale(waited) && p.holding > 0 && <span aria-label="等待超过 48 小时"> !</span>}</td>
          <td style={pinEnd(3)} className={cn(rowPin(on), "border-b px-1 py-2 text-center tabular-nums")}>{formatDuration(p.duration_median_seconds)}</td>
        </tr>;
      })}</tbody>
      <tfoot><tr className="bg-muted/40 font-semibold">
        <th scope="row" className="sticky start-0 z-10 border-e bg-muted px-3 py-3 text-start">
          <span className="flex items-center gap-1 whitespace-nowrap">团队合计<span className="ms-1 text-xs font-normal text-muted-foreground">{people.length} 人</span>
            <WorkloadHelp label="团队合计">每个亮点代表当天有操作的 1 人，最多显示 12 人。</WorkloadHelp>
          </span>
        </th>
        {days.map((d, i) => {
          const worked = people.filter(p => p.daily[i] && (p.daily[i].handled || p.daily[i].active_seconds)).length;
          const v = people.reduce((n, p) => n + (p.daily[i] ? metricValue(p.daily[i], metric) : 0), 0);
          return <td key={d.day} className="py-2 text-center"><span className="grid justify-items-center gap-1">
            <span aria-hidden="true" className="flex gap-0.5">{Array.from({ length: Math.min(12, people.length) }, (_, k) => <i key={k} className={cn("size-1 rounded-full", k < worked ? "bg-primary" : "bg-border")} />)}</span>
            <span className="tabular-nums">{show(v) || 0}</span></span></td>;
        })}
        <td style={pinEnd(0)} className="sticky z-10 border-s bg-muted px-1 text-center tabular-nums">{show(people.reduce((n, p) => n + total(p), 0)) || 0}</td>
        <td style={pinEnd(1)} className="sticky z-10 bg-muted px-1 text-center tabular-nums">{decided}</td>
        <td style={pinEnd(2)} className="sticky z-10 bg-muted px-1 text-center tabular-nums">{holding}</td>
        <td style={pinEnd(3)} className="sticky z-10 bg-muted px-1 text-center tabular-nums">{formatDuration(durations.length ? durations[Math.floor(durations.length / 2)] : null)}</td>
      </tr></tfoot>
    </table></div></div>
  </div>;
}
function ZoomControl({ zoom, setZoom }: { zoom: number; setZoom: (update: (z: number) => number) => void }) {
  return <div role="group" aria-label="日期列缩放" title="拖动查看日期，放大后可横向滚动" className="hidden items-center rounded-md border p-0.5 md:inline-flex">
    <Button size="icon" variant="ghost" className="size-7" aria-label="缩小日期列" disabled={zoom === 0} onClick={() => setZoom(z => z - 1)}><ZoomOut /></Button>
    <Button size="sm" variant="ghost" className="h-7 min-w-12 px-1.5 tabular-nums" aria-label="重置日期列缩放" disabled={zoom === 0} onClick={() => setZoom(() => 0)}>
      {zoomSteps[zoom] * 100}%</Button>
    <Button size="icon" variant="ghost" className="size-7" aria-label="放大日期列" disabled={zoom === zoomSteps.length - 1} onClick={() => setZoom(z => z + 1)}><ZoomIn /></Button>
  </div>;
}
function PeopleCards({ people, members, open }: { people: Person[]; members: Map<string, Member>; open: (id: string) => void }) {
  return <ul className="grid gap-2">{people.map(p => {
    const member = members.get(p.admin_id), name = member?.label ?? p.admin_id, top = Math.max(1, ...p.daily.map(d => d.handled)), waited = waitHours(p.oldest_holding_since);
    return <li key={p.admin_id}><button type="button" onClick={() => open(p.admin_id)} className={cn(panel, "w-full p-3 text-start focus-visible:outline-2 focus-visible:outline-primary")}>
      <span className="flex items-center gap-2.5"><Avatar id={p.admin_id} label={name} />
        <span className="grid min-w-0 flex-1"><span className="flex items-center gap-1.5 font-medium"><span className="truncate">{name}</span><Tags person={p} member={member} /></span>
          <span className="truncate text-xs text-muted-foreground">{personMeta(member) || p.admin_id}</span></span>
        <span aria-hidden="true" className="flex h-7 items-end gap-0.5">{p.daily.map(d => <i key={d.day} className={cn("w-1.5 rounded-sm bg-primary", !d.handled && "opacity-25")} style={{ height: Math.max(2, d.handled / top * 28) }} />)}</span></span>
      <span className="mt-2 grid grid-cols-3 gap-1.5 text-xs text-muted-foreground">
        <span className="rounded-md bg-muted px-2 py-1"><b className="block text-sm text-foreground tabular-nums">{p.handled}</b>处理量</span>
        <span className="rounded-md bg-muted px-2 py-1"><b className={cn("block text-sm tabular-nums", stale(waited) && p.holding > 0 ? "text-warning" : "text-foreground")}>{p.holding}</b>当前持有</span>
        <span className="rounded-md bg-muted px-2 py-1"><b className="block text-sm text-foreground tabular-nums">{formatDuration(p.duration_median_seconds)}</b>用时中位</span></span>
    </button></li>;
  })}</ul>;
}
export function WorkloadPage({ allowedSources }: { allowedSources?: string[] } = {}) {
  const [query, patch] = useQuery();
  const today = shanghaiToday();
  const { from, to } = resolveRange(query.from, query.to, today);
  const source = query.source && query.source in sourceNames ? query.source : "";
  const metric: Metric = query.metric === "active" ? "active" : "handled";
  const sort = parseSort(query.sort);
  const search = query.q ?? "", selected = query.record ?? "";
  const span = spanOf(from, to), preset = to === today && (spans as readonly number[]).includes(span) ? String(span) : "custom";
  const current = useResource(apiPath(workloadPath, rangeQuery(from, to, source)), true);
  const before = previousRange(from, to);
  const previous = useResource(apiPath(workloadPath, rangeQuery(before.from, before.to, source)), true);
  const data = useMemo(() => current.page ? parseWorkload(current.page) : undefined, [current.page]);
  const compare = useMemo(() => previous.page ? parseWorkload(previous.page) : undefined, [previous.page]);
  const directory = useAdminDirectory(data?.people.map(p => p.admin_id) ?? []);
  const people = useMemo(() => data ? sortPeople(data.people.filter(p => matchesQuery(search, p.admin_id, directory.label(p.admin_id))),
    sort.key, sort.direction, metric, directory.label) : [], [data, search, sort.key, sort.direction, metric, directory.known]);
  const [draft, setDraft] = useState(search);
  const [zoom, setZoomState] = useState(0);
  const setZoom = useCallback((update: (z: number) => number) => setZoomState(z => Math.min(zoomSteps.length - 1, Math.max(0, update(z)))), []);
  // A failed name lookup only costs the names, so it is a dismissible notice rather than page content.
  useEffect(() => {
    if (!directory.failed) { toast.dismiss(directoryNotice); return; }
    toast.error("部分人员姓名读取失败", { id: directoryNotice, description: "暂以账号 ID 显示。", action: { label: "重试", onClick: directory.retry } });
    return () => { toast.dismiss(directoryNotice); };
  }, [directory.failed, directory.retry]);
  const range = (next: { from: string; to: string }) => patch({ from: next.from, to: next.to, record: undefined });
  const pan = (days: number) => {
    const nextTo = addDays(to, days) > today ? today : addDays(to, days);
    if (nextTo !== to) range({ from: addDays(nextTo, -(span - 1)), to: nextTo });
  };
  const onSort = (key: SortKey) => patch({ sort: key + ":" + (sort.key === key && sort.direction === -1 ? "asc" : "desc") });
  const refresh = () => { current.refresh(); previous.refresh(); };
  const loading = current.loading || previous.loading;
  const open = (id: string) => patch({ record: id });
  const nextDisabled = to >= today;
  return <div className="grid min-w-0 gap-4">
    <Cards current={data} previous={compare} loading={loading} />
    <section aria-label="人员工作量" className={cn(panel, "overflow-hidden")}>
      <div className="border-b p-3">
        <ListToolbar embedded refresh={refresh} loading={loading} actions={
          <WorkloadHelp label="工作量操作与统计">
            <p className="mb-2 hidden md:block">左右拖动或聚焦表格后按 ← →，按天移动日期范围。表格超宽时可横向滚动查看日期。Ctrl / ⌘ + 滚轮可缩放。</p>
            <p>{allowedSources ? "统计范围：创作者与举报处理工单的操作记录。" : "统计范围：审核、创作者、举报、客服、额度发放工单的操作记录；客服逐条回复、活动、提现与结算不在其中。"}日界线为北京时间。</p>
          </WorkloadHelp>
        }>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <Button variant="outline" size="icon" aria-label="上一周期" onClick={() => range(shiftRange(from, to, -1, today))}>‹</Button>
            <Button variant="outline" size="icon" aria-label="下一周期" disabled={nextDisabled} onClick={() => range(shiftRange(from, to, 1, today))}>›</Button>
            <SelectControl aria-label="时间范围" className={selectClass + " text-foreground"} value={preset} onValueChange={v => v !== "custom" && range({ from: addDays(today, -(Number(v) - 1)), to: today })}>
              {spans.map(n => <option key={n} value={n}>近 {n} 天</option>)}{preset === "custom" && <option value="custom">{from} 至 {to}</option>}
            </SelectControl>
            <SelectControl aria-label="来源" className={selectClass + " text-foreground"} value={source} onValueChange={v => patch({ source: v || undefined, record: undefined })}>
              <option value="">全部来源</option>{Object.entries(sourceNames).filter(([key]) => !allowedSources || allowedSources.includes(key)).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </SelectControl>
            <div role="group" aria-label="日期格显示" className="inline-flex rounded-md border p-0.5">
              {([["handled", "处理量"], ["active", "活跃时长（估算）"]] as const).map(([key, name]) =>
                <Button key={key} size="sm" variant={metric === key ? "secondary" : "ghost"} aria-pressed={metric === key} className="h-7"
                  onClick={() => patch({ metric: key === "handled" ? undefined : key })}>{name}</Button>)}
            </div>
            {metric === "active" && <span className="text-xs text-muted-foreground"><MetricLabel label="口径说明" description={activeHelp} /></span>}
            <form className="relative min-w-32 max-w-52 flex-1" onSubmit={e => { e.preventDefault(); patch({ q: draft.trim() || undefined }); }}>
              <button type="submit" aria-label="搜索人员" className="absolute inset-y-0 start-0 grid w-9 place-items-center text-muted-foreground hover:text-foreground"><ListIcon name="search" /></button>
              <Input aria-label="搜索人员" placeholder="搜索姓名或账号" value={draft} className="h-8 ps-9"
                onChange={e => { setDraft(e.target.value); if (!e.target.value) patch({ q: undefined }); }} />
            </form>
            <ZoomControl zoom={zoom} setZoom={setZoom} />
          </div>
        </ListToolbar>
      </div>
      {current.error && <div className="p-3"><ReadFeedback error={current.error} refresh={current.refresh} /></div>}
      {!data ? (current.error ? null : <div className="p-3" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="mb-2 h-10" />)}</div>)
        : !data.people.length ? <ListEmpty title="该范围内没有处理记录" description="也没有配置审核人员。可在流程配置中选择审核人员。" />
        : !people.length ? <ListEmpty title="没有符合搜索的人员" />
        : <>
          <div className="hidden md:block"><MatrixTable days={data.days} people={people} metric={metric} sort={sort} onSort={onSort}
            label={directory.label} members={directory.known} open={open} selected={selected} zoom={zoom} setZoom={setZoom} pan={pan} /></div>
          <div className="p-3 md:hidden"><PeopleCards people={people} members={directory.known} open={open} /></div>
        </>}
    </section>
    {selected && data && <PersonDrawer key={selected} id={selected} from={from} to={to} source={source}
      member={directory.known.get(selected)} summary={data.people.find(p => p.admin_id === selected)} close={() => patch({ record: undefined })} />}
  </div>;
}
