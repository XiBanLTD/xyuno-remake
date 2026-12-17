import { canAuditAccess } from "./domains/security-audit/access";
import { canReviewRisk } from "./security-audit-risk-reviews";
import { accountReturnSearch } from "./domains/accounts/account-return";
import { AuditReference } from "./security-audit-reference";
import { useQuery } from './infra/query';
import { auditRequestStage } from "../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/security-audit-services.mjs";
import { RiskReviewConclusionBadge, AuditRiskTag } from './security-audit-badges';
import { RequestNotification } from "@/live/shared/lists/request-notification";
import { toast } from "sonner";
import { useEffect, useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { Link } from "@tanstack/react-router";
import { defaultTablePageSize, DataTable, DeferredLoading, FilterField, ListPanel, SelectControl, type DataColumn } from "@xinyuzhou/admin-ui";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { beijingDay, shiftDay } from "./security-audit-date";
import { RightDrawer } from "@/components/shared/right-drawer";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tooltip as HelpTooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { useTableColumns } from "@/lib/table-columns";
import { useAdmin } from "./auth/session";
import { AuditScopeInfo } from "./security-audit-info";
import { downloadAuditCsv } from "./security-audit-export";
import { object, rows, str, type Row } from "./infra/api";
import { useAuditData, useAuditDemo } from "./security-audit-data";
import { ListToolbar } from "./shared/lists/list-toolbar";
import { ListPagination } from "./shared/lists/list-pagination";
import { DashboardTrend } from "./domains/analytics/dashboard-trend";
import { chartGrid, chartTooltipStyle, seriesColor } from "./shared/charts/chart-style";

const count = (value: unknown) => value == null ? "—" : Number(value).toLocaleString("zh-CN");
const rate = (value: unknown) => value == null ? "—" : (Number(value) * 100).toFixed(1) + "%";
const time = (value: unknown) => value ? new Date(str(value)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";
function ScopeHelp({ label, children, mark = "?" }: { label: string; children: ReactNode; mark?: "?" | "!" }) {
 const [open, setOpen] = useState(false);
 return <HelpTooltip open={open} onOpenChange={setOpen}><TooltipTrigger asChild><Button onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} type="button" size="icon" variant="ghost" className="size-6 rounded-full border text-xs text-muted-foreground" aria-label={"查看" + label}>{mark}</Button></TooltipTrigger><TooltipContent side="bottom" className="max-w-[min(22rem,calc(100vw-2rem))] text-xs leading-6">{children}</TooltipContent></HelpTooltip>;
}
type DistributionItem = { id: string; label: string; count: number; color: string };
function DistributionHeading({ title, helpLabel, help, children }: { title: string; helpLabel: string; help: ReactNode; children: ReactNode }) {
 return <div className="flex min-h-8 flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><h2 className="text-sm font-semibold">{title}</h2><ScopeHelp label={helpLabel}>{help}</ScopeHelp></div><div className="flex flex-wrap items-center gap-2">{children}</div></div>;
}
function DistributionOrder({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
 return <SelectControl aria-label={label} className="h-8 w-32 shrink-0 text-xs" value={value} onValueChange={onChange}><option value="desc">从高到低</option><option value="asc">从低到高</option></SelectControl>;
}
function DistributionBars({ items, total, available, order }: { items: DistributionItem[]; total: number; available: boolean; order: string }) {
 const sorted = [...items].sort((a, b) => (order === "asc" ? 1 : -1) * (a.count - b.count));
 return <div className="grid gap-4">{sorted.map(item => {
  const width = available && total ? item.count / total * 100 : 0;
  return <div key={item.id} className="grid gap-2"><div className="flex justify-between gap-3 text-xs"><span>{item.label}</span><span className="flex items-center gap-3 tabular-nums"><span>{available ? count(item.count) : "—"}<span className="ml-1 text-muted-foreground">次</span></span><span className="min-w-12 text-right text-muted-foreground">{available && total ? rate(width / 100) : "—"}</span></span></div><div className="h-2 overflow-hidden rounded-full bg-muted">{available && <div className="h-full rounded-full" style={{ width: width + "%", background: item.color }} />}</div></div>;
 })}</div>;
}
function PublicationDistribution({ statuses, ready, order }: { statuses: Row[]; ready: boolean; order: string }) {
 const total = statuses.reduce((sum, item) => sum + Number(item.count), 0);
 const known = ["approved", "pending", "rejected", "cancelled"];
 const items = [...known.map((status, index) => ({ id: status, label: ["通过", "待审", "拒绝", "取消"][index], count: statuses.filter(item => item.status === status).reduce((sum, item) => sum + Number(item.count), 0) })), { id: "other", label: "其他状态", count: statuses.filter(item => !known.includes(str(item.status))).reduce((sum, item) => sum + Number(item.count), 0) }].map((item, index) => ({ ...item, color: seriesColor(index) }));
 return <><DistributionBars items={items} total={total} available={ready} order={order} />{ready && !total && <p className="text-xs text-muted-foreground">所选范围暂无发布审核记录</p>}</>;
}
function MetricMiniTrend({items,field,label,color}:{items:Row[];field:string;label:string;color:string}){
 return <div aria-label={label+'所选范围趋势'} className="relative h-12 min-w-0 w-full [&_.recharts-surface:focus:not(:focus-visible)]:outline-none [&_.recharts-surface:focus-visible]:outline-2 [&_.recharts-surface:focus-visible]:outline-offset-2 [&_.recharts-surface:focus-visible]:outline-ring">
   <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 180, height: 48 }}><LineChart data={items} margin={{ top: 5, right: 4, bottom: 3, left: 4 }} accessibilityLayer>
     <CartesianGrid {...chartGrid} horizontalCoordinatesGenerator={({ height }) => [height - 3]} />
     <XAxis dataKey="date" hide />
     <Tooltip filterNull={false} isAnimationActive={false} allowEscapeViewBox={{ x: true, y: true }} contentStyle={chartTooltipStyle} labelFormatter={date => `${str(date)} · 北京时间`} formatter={raw => [raw == null ? "暂无数据" : count(raw) + (field === "participant_count" ? " 人" : " 次"), label]} />
     <Line type="linear" dataKey={field} name={label} stroke={color} strokeWidth={2} dot={items.filter(item => item[field] != null).length === 1 ? { r: 2.5 } : false} activeDot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
   </LineChart></ResponsiveContainer>
   {!items.some(item => item[field] != null) && <span className="pointer-events-none absolute inset-0 grid place-items-center text-[10px] text-muted-foreground">暂无趋势</span>}
 </div>;
}
function MetricChange({value,users=false}:{value:Row;users?:boolean}){
 const state=str(value.state),delta=Number(value.delta),ratio=value.ratio;
 const change=state==='unavailable'||!state?'—':state==='new'?'新增':state==='same'?'持平':ratio==null?'—':`${delta>0?'+':''}${(Number(ratio)*100).toFixed(1)}%`;
 return <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-xs"><span className="text-muted-foreground">近7日{users?'参与':'新增'} {count(value.current)}</span><span className="font-medium tabular-nums" title={`截至所选结束日期前一天的7个完整北京自然日，对比前7日；前7日 ${count(value.previous)}，差值 ${count(value.delta)}`}>{change}</span></div>;
}
function useSafetyRead(path: string) { return useAuditData(path); }

function State({ read }: { read: ReturnType<typeof useSafetyRead> }) {
  return <><RequestNotification message={read.error} retained={!!read.data} onRetry={read.refresh} />{read.loading && !read.data && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取…</p></DeferredLoading>}</>;
}
function SafetyTrend({ trend, available, ready = true, renderHeader, overall = false }: { trend: Row[]; available: boolean; ready?: boolean; overall?: boolean; renderHeader?: (legend: ReactNode) => ReactNode }) {
  if (!ready || !available) return <>{renderHeader?.(null)}<div className="grid min-h-24 place-items-center rounded-lg bg-muted/15"><p className="text-sm text-muted-foreground">{ready ? overall ? "所选范围暂无审核记录" : "暂无已关联用户数据" : "行为数据待读取"}</p></div></>;
  return <DashboardTrend curveType="monotone" items={trend.map(item => ({ ...item, day: item.date }))} fields={trend.some(item => item.risk_count != null) ? ["total", "risk_count"] : ["total"]} periodField="day" seriesLabels={{ total: overall ? "全部审核记录" : "已关联审核记录", risk_count: "云检测风险" }} units="次" detail={false} renderHeader={renderHeader} />;
}
function BehaviorDistribution({ stages, available, order = "desc" }: { stages: Row[]; available: boolean; order?: string }) {
  const ordered = [...(stages.some(stage => stage.id === "card") ? [{ id: "card", label: "卡片发布审核" }] : []), { id: "input", label: "用户输入" }, { id: "output", label: "模型输出" }, { id: "unknown", label: "未分类" }].filter(item => stages.some(stage => stage.id === item.id));
  const items = ordered.map(item => ({ ...item, color: seriesColor(["card", "input", "output", "unknown"].indexOf(item.id)), count: Number(stages.find(stage => stage.id === item.id)?.total ?? 0) }));
  const total = stages.reduce((sum, item) => sum + Number(item.total), 0);
  return <DistributionBars items={items} total={total} available={available} order={order} />;
}

function UserRiskReview({ item, latest, account, range, superadmin }: { item: Row; latest: boolean; account: Row; range: {start: string; end: string}; superadmin: boolean }) {
  const actionable = superadmin && item.state === "confirmed" && item.direction === "input" && item.input_attribution === "current_user" && item.counts_as_user_violation === true && !!item.audit_record_id;
  const attribution = item.direction === "output" ? "模型输出 · 不归责用户" : item.input_attribution === "current_user" ? "用户输入 · 当前用户" : "用户输入 · 归因未明确";
  return <article className="grid gap-2 border-t pt-3 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-medium">{latest ? "最新人工确认用户违规" : attribution}</p>
      <RiskReviewConclusionBadge value={item.state} />
    </div>
    {latest && <p className="text-muted-foreground">{attribution}</p>}
    <p className="text-muted-foreground">检测 {time(item.request_time)}{item.decided_at ? <> · 复核 {time(item.decided_at)}</> : " · 等待复核"}</p>
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      <Link to="/$module" params={{module: "content-audits"}} search={{tab: "risk", risk_review_id: str(item.id), account_id: str(account.account_id), tenant_id: str(account.tenant_id)}} className="text-primary underline">查看工单</Link>
      {item.audit_record_id && <AuditReference id={str(item.audit_record_id)} tab="conversation">查看关联审计</AuditReference>}
      {actionable && <Link to="/$module" params={{module: "accounts"}} search={{record: str(account.account_id), tenant_id: str(account.tenant_id), risk_review_id: str(item.id), audit_record_id: str(item.audit_record_id), start_date: range.start, end_date: range.end}} className="text-primary underline">人工账号处置</Link>}
    </div>
  </article>;
}
function UserRiskProfile({riskProfile, reviews, latest, account, range, superadmin}: {riskProfile: Row; reviews: Row[]; latest: Row; account: Row; range: {start: string; end: string}; superadmin: boolean}) {
  const [expanded, setExpanded] = useState(false);
  const metrics = [["AI 命中", "ai_hits"], ["待复核", "pending"], ["已驳回", "dismissed"], ["人工确认用户违规", "confirmed_user_violations"], ["重复确认", "repeat_confirmations"], ["模型输出已确认", "model_output_confirmed"]];
  return <section className="grid gap-3 rounded-xl border bg-muted/20 p-4" aria-label="风险复核">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">风险复核</h3>
      <AuditScopeInfo label="风险复核统计口径"><p>AI 命中按实时护栏 R1–R4 统计。模型输出不归责用户。</p><p>重复确认为所选检测区间内用户违规确认除首条外的次数。</p></AuditScopeInfo>
    </div>
    <p className="text-xs text-muted-foreground">检测范围：{range.start} 至 {range.end}</p>
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">{metrics.map(([label, key]) => <div key={key}>
      <dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-semibold tabular-nums">{count(riskProfile[key])}</dd>
    </div>)}</dl>
    {(expanded ? reviews : reviews.slice(0, 3)).map(item => <UserRiskReview key={str(item.id)} item={item} latest={item.id === latest.id} account={account} range={range} superadmin={superadmin} />)}
    {reviews.length > 3 && <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "收起其他复核" : `展开其他 ${reviews.length - 3} 条复核`}</Button>}
  </section>;
}

function UserBehaviorDetail({ account, close, range }: { account: Row; close: () => void; range: { start: string; end: string } }) {
  const params = new URLSearchParams({ tenant_id: str(account.tenant_id), start_date: range.start, end_date: range.end });
  const read = useSafetyRead("/users/" + encodeURIComponent(str(account.account_id)) + "?" + params);
  const user = object(read.data?.user);
  const {target, profile = {}} = useAdmin();
  const riskProfile = object(read.data?.risk_profile);
  const trusted = target?.version === "v1" && !read.error && !read.loading && user.account_id === account.account_id && user.tenant_id === account.tenant_id;
  const allowed = canReviewRisk(profile);
  const latest = object(riskProfile.latest_user_violation);
  const reviews = [latest, ...rows(riskProfile.recent_reviews)].filter((item, index, all) => item.id && all.findIndex(other => other.id === item.id) === index);
  const recordGroups = new Map<string, Row[]>();
  for (const record of rows(read.data?.recent_records)) {
    const day = record.request_time ? new Date(str(record.request_time)).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric" }) : "日期未提供";
    recordGroups.set(day, [...(recordGroups.get(day) ?? []), record]);
  }
  const riskLabels = rows(read.data?.top_labels).slice().sort((a, b) => Number(b.count) - Number(a.count));
  const maxLabelCount = Math.max(1, ...riskLabels.map(item => Number(item.count)));
  const scene = (code: unknown) => auditRequestStage(str(code)) === "input" ? "用户输入" : auditRequestStage(str(code)) === "output" ? "模型输出" : code === "card_publication_review" ? "卡片发布审核" : code === "card_security_check" ? "卡片内容" : "场景未分类";

  return <RightDrawer title="用户安全行为" description={str(account.account_id)} onClose={close}>
    <div className="grid gap-5"><State read={read} />{trusted && read.data && <>
      {trusted && allowed && read.data.risk_profile != null && <UserRiskProfile riskProfile={riskProfile} reviews={reviews} latest={latest} account={account} range={range} superadmin={profile.role === "superadmin"} />}
      <dl className="grid grid-cols-2 gap-4 text-sm">{[["审核记录", count(user.record_count)], ["云检出风险", Number(user.cloud_record_count) > 0 ? count(user.risk_count) : "—"], ["风险检出率", rate(user.risk_rate)], ["审核活跃天", count(user.active_days)], ["最近审核", time(user.last_detected_at)], ["租户", str(user.tenant_id)]].map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-all font-medium">{value}</dd></div>)}</dl>
      <section className="grid gap-3 border-t pt-4"><h3 className="text-sm font-semibold">检测趋势</h3><SafetyTrend trend={rows(read.data.trend)} available={Number(user.record_count) > 0} /></section>
      <section className="grid gap-3 border-t pt-4"><h3 className="text-sm font-semibold">审核场景</h3><BehaviorDistribution stages={rows(read.data.stages)} available={Number(user.record_count) > 0} /></section>
      <section aria-label="最近记录" className="grid gap-4 border-t pt-4"><h3 className="text-sm font-semibold">最近记录</h3>{recordGroups.size ? [...recordGroups].map(([day, records]) => <div key={day} className="grid gap-2"><h4 className="text-xs font-medium text-muted-foreground">{day}</h4><ol className="ml-1 border-l border-border">{records.map(item => {
        const isInput = auditRequestStage(str(item.service_code)) === "input";
        return <li key={str(item.id)} className="relative ml-3 even:bg-muted/30"><span aria-hidden="true" className="absolute -left-[17px] top-4 size-2 rounded-full border-2 border-background bg-muted-foreground/60" /><AuditReference id={str(item.id)} tab={item.service_code === "card_publication_review" ? "card" : "conversation"} ariaLabel={`查看 ${time(item.request_time)} 的检测记录`} fallbackClassName="grid min-w-0 gap-2 rounded-md px-2 py-2.5" className="grid min-w-0 gap-2 rounded-md px-2 py-2.5 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><div className="flex min-w-0 items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-3"><time dateTime={str(item.request_time)} className="shrink-0 text-xs tabular-nums text-muted-foreground">{item.request_time ? new Date(str(item.request_time)).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false }) : "—"}</time><span className="text-xs">{scene(item.service_code)}</span></div>{item.service_code === "card_publication_review" ? <Badge tone="neutral" className="text-[10px]">业务审核记录</Badge> : <AuditRiskTag value={item.risk_level} className="text-[10px]" />}</div><p className="line-clamp-2 break-words text-xs leading-relaxed text-muted-foreground">{(item.service_code === "card_publication_review" ? "卡片发布审核申请" : isInput ? "未提供用户输入摘要" : scene(item.service_code) === "模型输出" ? "此条为模型输出记录" : "未提供用户输入摘要")}</p>{str(item.id).trim() && <span className="justify-self-end text-[10px] text-primary">查看记录</span>}</AuditReference></li>;
      })}</ol></div>) : <p className="rounded-md bg-muted/30 px-3 py-5 text-center text-xs text-muted-foreground">暂无最近检测记录</p>}</section>
      <section aria-label="风险标签排行" className="grid gap-4 border-t pt-4"><div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">风险标签</h3><AuditScopeInfo label="风险标签统计口径"><p>同一请求可命中多个标签。横条以最高命中次数为基准，不表示风险占比。</p></AuditScopeInfo></div>{riskLabels.length ? <ol className="grid gap-4">{riskLabels.map((item, index) => <li key={str(item.label)} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 gap-y-2"><span className="pt-0.5 text-[10px] tabular-nums text-muted-foreground">{String(index + 1).padStart(2, "0")}</span><div className="flex min-w-0 items-start justify-between gap-3 text-xs"><span className="min-w-0 break-words">{str(item.label)}</span><span className="shrink-0 tabular-nums font-medium">{count(item.count)}<span className="ml-1 font-normal text-muted-foreground">次</span></span></div><div className="col-start-2 h-1.5 overflow-hidden rounded-full bg-muted"><div data-label-bar={str(item.label)} className="h-full rounded-full" style={{ width: `${Number(item.count) / maxLabelCount * 100}%`, background: seriesColor(index) }} /></div></li>)}</ol> : <p className="rounded-md bg-muted/30 px-3 py-5 text-center text-xs text-muted-foreground">暂无风险标签</p>}</section>
    </>}</div>
  </RightDrawer>;
}

export function AuditUsersPage() {
  const demo = useAuditDemo();
  const today = beijingDay();
  const [routeQuery, patchQuery] = useQuery();
  const routeRange = () => {
    const start = routeQuery.start_date, end = routeQuery.end_date;
    const valid = (day: string | undefined): day is string => !!day && /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
    return valid(start) && valid(end) && start <= end && end <= today && end <= shiftDay(start, 89) ? {start, end} : {start: shiftDay(today, -29), end: today};
  };
  const [range, setRange] = useState(routeRange);
  const {token, target, profile = {}}=useAdmin();
  const canSeeRealtime = target?.version === "v1" && canReviewRisk(profile);
  const [exporting,setExporting]=useState(false);

  const [query, setQuery] = useState(routeQuery.account_id || "");
  const [search, setSearch] = useState(routeQuery.account_id || "");
  const [risk, setRisk] = useState("all");
  const [stageOrder, setStageOrder] = useState("desc");
  const [publicationOrder, setPublicationOrder] = useState("desc");
  const [stageScope, setStageScope] = useState("all");
  const [trendScope, setTrendScope] = useState("all");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<number>(defaultTablePageSize);
  const [selected, setSelected] = useState<Row>();
  const [detailMode, setDetailMode] = useState(demo);
  useEffect(() => {
    setRange(routeRange());
    setSelected(undefined);
    if (routeQuery.account_id && routeQuery.tenant_id) { setDetailMode(demo); setSelected({account_id: routeQuery.account_id, tenant_id: routeQuery.tenant_id}); }
  }, [routeQuery.account_id, routeQuery.tenant_id, routeQuery.start_date, routeQuery.end_date, demo]);
  useEffect(() => { if (!routeQuery.account_id || !routeQuery.tenant_id) setSelected(undefined); setPage(1); setQuery(routeQuery.account_id || ""); setSearch(routeQuery.account_id || ""); setRisk("all"); }, [demo]);
  const params = new URLSearchParams({ page: String(page), page_size: String(size), risk, start_date: range.start, end_date: range.end });
  if (search) params.set("q", search);
  const read = useSafetyRead("/users?" + params);
  const data = read.data, summary = object(data?.summary);
  const participants = Number(summary.participant_count);
  const hasLinked = Number(summary.linked_count) > 0;
  const items = rows(data?.items);
  const showUnlinked = object(data?.visibility).unlinked === true;
  const associationCoverage = summary.linked_count != null && Number(summary.record_count) > 0 ? Number(summary.linked_count) / Number(summary.record_count) : null;
  const metrics = [
    { label: '已同步', field: 'record_count', scope: '所选范围内的云检测与历史卡片发布审核记录，排除可验证本地数据；按各来源记录去重。' },
    { label: '已关联', field: 'linked_count', scope: '所选范围、已同时关联租户和账号的审核记录数；不按用户去重。' },
    ...(showUnlinked ? [{ label: '待关联', field: 'unlinked_count', scope: '所选范围、尚未同时关联租户和账号的检测记录数；这些记录不计入用户行为。' }] : []),
    { label: '关联用户', field: 'participant_count', scope: '所选范围有已关联审核记录的去重用户数，按租户与账号组合去重。' },
  ];
  const cloudStages = rows(data?.cloud_stages);
  const allStages = [...cloudStages, { id: "card", total: Number(summary.publication_review_count ?? 0) }];
  const stageItems = (stageScope === "all" ? allStages : stageScope === "cloud" ? cloudStages : rows(data?.stages)).filter(item => Number(item.total) > 0);
  const stageTotal = stageItems.reduce((sum, item) => sum + Number(item.total), 0);
  const cloudTotal = cloudStages.reduce((sum, item) => sum + Number(item.total), 0);
  const cloudRisk = cloudStages.reduce((sum, item) => sum + Number(item.risk_count), 0);
  const selectedCloudTotal = stageScope === "linked" ? Number(summary.linked_cloud_record_count ?? 0) : cloudTotal;
  const selectedCloudRisk = stageScope === "linked" ? Number(summary.linked_risk_count ?? 0) : cloudRisk;
  const overallTrend = trendScope === "all";
  const trendItems = rows(overallTrend ? data?.overall_trend : data?.trend);
  const trendRecordCount = overallTrend ? summary.record_count : summary.linked_count;
  const trendCloudCount = overallTrend ? summary.cloud_record_count : summary.linked_cloud_record_count;
  const trendRiskCount = overallTrend ? cloudRisk : summary.linked_risk_count;
  const summaryTrend=rows(data?.summary_trend),comparison=object(data?.summary_comparison);
  const columns:DataColumn<Row>[]=[
   {id:'account',header:'账号 / 租户',cell:item=><div className="break-all"><span className="block font-medium">{str(item.account_id)}</span><span className="text-xs text-muted-foreground">{str(item.tenant_id)}</span></div>},
   {id:'requests',header:'审核记录',align:'end',defaultWidth:110,cell:item=>count(item.record_count)},
   {id:'risk',header:'云检出风险',align:'end',defaultWidth:110,cell:item=>Number(item.cloud_record_count) > 0 ? count(item.risk_count) : "—"},
   ...(canSeeRealtime ? [{id: 'realtime', header: '实时 AI 命中', align: 'end' as const, defaultWidth: 120, cell: (item: Row) => count(item.realtime_hit_count)}] : []),
   {id:'rate',header:'风险率',align:'end',defaultWidth:110,cell:item=>rate(item.risk_rate)},
   {id:'risk-reasons',header:'风险原因',defaultWidth:220,cell:item=>{
    const reasons=Number(item.risk_count)>0?rows(item.top_labels).map(label=>str(label.label)).filter(Boolean).join('、'):'';
    return <span className="line-clamp-2 break-words" title={reasons||undefined}>{reasons||'—'}</span>;
   }},
   {id:'days',header:'审核活跃天',align:'end',defaultWidth:120,cell:item=>count(item.active_days)},
   {id:'last',header:'最近审核',defaultWidth:185,cell:item=>time(item.last_detected_at)},
   {id:'actions',header:'操作',fixed:true,defaultWidth:100,cell:item=><Button size="sm" variant="link" onClick={()=>{setDetailMode(demo);setSelected(item);}}>查看画像</Button>},
  ];
  const table=useTableColumns('business','security-audit-users',columns);
  const unlinkedColumns:DataColumn<Row>[]=[
        {id:'time',header:'检测时间',defaultWidth:185,cell:item=>time(item.request_time)},
        {id:'request',header:'检测请求 ID',cell:item=><span className="block max-w-64 break-all font-mono text-xs">{str(item.detection_request_id)}</span>},
        {id:'service',header:'检测场景',defaultWidth:170,cell:item=><Badge variant="outline">{auditRequestStage(str(item.service_code)) === "input"?'用户输入':auditRequestStage(str(item.service_code)) === "output"?'模型输出':str(item.service_code)}</Badge>},
        {id:'result',header:'风险等级',defaultWidth:100,cell:item=><AuditRiskTag value={item.risk_level} />},
        {id:'detail',header:'操作',defaultWidth:100,cell:item=>str(item.id).trim() ? <AuditReference id={str(item.id)} tab="conversation" className={buttonVariants({ size: "sm", variant: "link" })}>查看记录</AuditReference> : "—"},
      ];
  const unlinkedTable=useTableColumns('business','security-audit-unlinked-recent-responsive',unlinkedColumns);
  async function exportUsers(){
   if(exporting)return;setExporting(true);
   const filters=new URLSearchParams({risk,start_date:range.start,end_date:range.end});if(search)filters.set('q',search);
   try{const total=await downloadAuditCsv(token,'/users/export?'+filters,demo);toast.success(`已导出 ${total} 个账号。`);}catch(error){toast.error((error as Error).message);}finally{setExporting(false);}
  }
  return <>
    {routeQuery.return_account_id && routeQuery.return_account_tenant && <Link className="text-sm text-primary underline" to="/$module" params={{module:"accounts"}} search={accountReturnSearch(routeQuery)}>返回用户档案</Link>}

    <ListToolbar embedded refresh={read.refresh} loading={read.loading}><DatePicker required label="开始日期" value={range.start} min={shiftDay(range.end, -89)} max={range.end} onChange={start => { setRange(value => ({ ...value, start })); setPage(1); setSelected(undefined); }} /><span className="text-muted-foreground" aria-hidden="true">—</span><DatePicker required label="结束日期" value={range.end} min={range.start} max={shiftDay(range.start, 89) < today ? shiftDay(range.start, 89) : today} onChange={end => { setRange(value => ({ ...value, end })); setPage(1); setSelected(undefined); }} /><AuditScopeInfo label="日期范围说明"><p>按北京时间自然日统计，包含开始和结束日期，最多查询 90 天。指标、趋势、明细、画像及导出均使用所选范围；近7日比较截至所选结束日期的前一天。</p></AuditScopeInfo></ListToolbar>
    <State read={read} />
    <div className={`grid gap-3 sm:grid-cols-2 ${showUnlinked ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>{metrics.map((metric,index)=><ListPanel key={metric.field} label={metric.label}><div className="flex h-6 items-center gap-2"><h2 className="text-xs text-muted-foreground">{metric.label}</h2><AuditScopeInfo label={metric.label+"统计口径"}><p>{metric.scope}</p>{metric.field === "linked_count" && <>{showUnlinked && <p>关联覆盖 <strong className="font-medium text-foreground">{rate(associationCoverage)}</strong></p>}<p>关联覆盖按同一日期与可见范围的已关联检测数除以已同步检测数计算，仅完整可见待关联记录时展示。卡片上下文关联不代表卡片内容已审核；对话关联与卡片上下文可能重叠，不可相加。</p></>}<p>{metric.field === "participant_count" ? "折线为每日去重用户数，不可逐日相加。近7日参与按各期独立去重。" : "折线为每日记录数，近7日新增为该期检测记录数。"}增减比较截至所选结束日期前一天的7个完整北京自然日与前7日，不是30日存量环比。</p><p>覆盖不完整显示—；零基数增加显示新增，均为零显示持平。</p></AuditScopeInfo></div><div className="flex min-w-0 items-center gap-3"><p className="shrink-0 text-3xl font-semibold tracking-tight tabular-nums">{count(summary[metric.field])}</p><div className="min-w-0 flex-1"><MetricMiniTrend items={summaryTrend} field={metric.field} label={metric.label} color={seriesColor(index)} /></div></div><MetricChange value={object(comparison[metric.field])} users={metric.field==='participant_count'} /></ListPanel>)}</div>
    {summary.cloud_record_count != null && <ListPanel label="审核记录来源"><div className="flex flex-wrap items-center gap-x-6 gap-y-3"><div className="flex shrink-0 items-center gap-2"><h2 className="text-sm font-semibold">审核记录来源</h2><ScopeHelp label="审核来源统计口径">发布审核按稳定租户与账号关联；发布拒绝不计入云端风险。风险率仅以已关联云检测为分母，无云检测显示 —。</ScopeHelp></div><dl className="grid min-w-0 flex-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">{[["云端安全检测", summary.cloud_record_count], ["历史卡片发布审核", summary.publication_review_count], ["发布审核拒绝", summary.publication_rejected_count]].map(([label, value]) => <div key={String(label)} className="flex flex-wrap items-baseline gap-x-2"><dt className="text-muted-foreground">{String(label)}</dt><dd className="whitespace-nowrap"> <strong className="font-semibold tabular-nums">{count(value)}</strong> 次</dd></div>)}</dl></div></ListPanel>}
    <div className="grid min-w-0 items-stretch gap-4 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"><ListPanel label="审核与云检测风险趋势"><SafetyTrend trend={trendItems} overall={overallTrend} available={Number(trendRecordCount) > 0} ready={!!data} renderHeader={legend => <div className="mb-3 grid gap-3"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-semibold">{overallTrend ? "审核与云检测风险趋势" : "已关联用户审核趋势"}</h2><SelectControl aria-label="趋势统计范围" className="h-8 w-40 text-xs" value={trendScope} onValueChange={setTrendScope}><option value="all">全部可见审核</option><option value="linked">已关联用户审核</option></SelectControl>{legend}</div><p className="text-xs text-muted-foreground">{overallTrend ? "按当前已导入记录逐日计数；审核包含发布审核与云检测，风险仅计云检测。待关联检测计入整体趋势，不计入用户画像。" : "仅计同时关联租户和账号的已导入审核记录。云检测无样本显示 —，不画风险线；待关联检测不计入本范围。"}</p><p className="text-right text-xs text-muted-foreground">{count(trendRecordCount)} 条{overallTrend ? "审核记录" : "已关联审核"} · 云检出风险 {Number(trendCloudCount) > 0 ? count(trendRiskCount) + " 次" : "—（无云检测样本）"}</p></div>} /></ListPanel>
      <ListPanel label="每日参与用户"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-semibold">每日参与用户</h2><ScopeHelp label="每日参与用户口径">每天按租户与账号组合去重，仅包含已关联审核记录，逐日人数不可相加。人均审核为所选范围已关联审核数除以去重参与用户数，单位为次/人。</ScopeHelp></div><div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground"><span>范围去重 <strong className="text-foreground">{count(summary.participant_count)}</strong> 人</span><span>人均审核 <strong className="text-foreground">{participants > 0 ? (Number(summary.linked_count) / participants).toFixed(1) : "—"}</strong> 次/人</span></div>{hasLinked ? <DashboardTrend items={rows(data?.trend).map(item => ({ ...item, day: item.date }))} fields={["active_users"]} periodField="day" seriesLabels={{ active_users: "参与用户" }} units="人" detail={false} /> : <div className="grid min-h-24 place-items-center text-sm text-muted-foreground">{data ? "暂无已关联用户数据" : "行为数据待读取"}</div>}</ListPanel>
    </div>
    <div className="grid min-w-0 items-stretch gap-4 xl:grid-cols-2">
      <ListPanel label="审核场景分布"><DistributionHeading title="审核场景分布" helpLabel="审核场景统计口径" help="全部可见审核包含卡片发布审核与云检测；比例以当前所选范围审核总数为分母。全部云检测包含可见的待关联检测，待关联检测不计入用户画像。底部云检测、云检出风险及风险率均使用所选范围内的云检测子集；无云检测样本显示 —。"><SelectControl aria-label="场景统计范围" className="h-8 w-36 shrink-0 text-xs" value={stageScope} onValueChange={setStageScope}><option value="all">全部可见审核</option><option value="linked">仅已关联审核</option><option value="cloud">全部云检测</option></SelectControl><DistributionOrder label="审核场景排序" value={stageOrder} onChange={setStageOrder} /></DistributionHeading><BehaviorDistribution stages={stageItems} available={!!data && stageTotal > 0} order={stageOrder} />{data && !stageTotal && <p className="text-xs text-muted-foreground">所选范围暂无审核记录</p>}<dl className="grid grid-cols-3 gap-3 border-t pt-4 text-xs">{[[stageScope === "linked" ? "已关联云检测" : "可见云检测", data ? count(selectedCloudTotal) : "—"], ["云检出风险", data && selectedCloudTotal > 0 ? count(selectedCloudRisk) : "—"], ["风险检出率", rate(data && selectedCloudTotal > 0 ? selectedCloudRisk / selectedCloudTotal : null)]].map(([label, value]) => <div key={label} className="grid gap-2"><dt className="text-muted-foreground">{label}</dt><dd className="text-base font-semibold tabular-nums">{value}</dd></div>)}</dl></ListPanel>
      <ListPanel label="发布审核状态分布"><DistributionHeading title="发布审核状态分布" helpLabel="发布审核状态口径" help="所选日期与可见租户范围内，按发布审核申请的当前状态计数；拒绝是业务审核结果，不代表云检测风险。"><DistributionOrder label="发布审核状态排序" value={publicationOrder} onChange={setPublicationOrder} /></DistributionHeading><PublicationDistribution statuses={rows(data?.publication_status)} ready={!!data?.publication_status} order={publicationOrder} /></ListPanel>
    </div>
    {showUnlinked && Number(summary.unlinked_count) > 0 && <div className="min-w-0 max-w-full overflow-hidden"><ListPanel label="待关联检测记录">
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><h2 className="text-sm font-semibold">待关联检测记录</h2><ScopeHelp label="待关联检测说明" mark="?">所选日期内有 {count(summary.unlinked_count)} 条检测记录尚无可验证的租户及账号关联。以下展示最近 8 条检测记录，不计入用户画像或已关联行为趋势。</ScopeHelp></div><Button size="sm" variant="outline" asChild><Link to="/$module" params={{module:'content-audits'}} search={{tab:"conversation"}}>查看审计记录</Link></Button></div>

      <div className="min-w-0 max-w-full overflow-x-auto"><DataTable tableLabel="待关联检测记录列表" rows={rows(data?.unlinked_recent)} rowKey={item=>str(item.id)} columns={unlinkedTable.visibleColumns} columnEditor={unlinkedTable.editor} sizing={unlinkedTable.sizing} rowOffset={0} empty="暂无待关联记录明细" /></div>
    </ListPanel></div>}
    <ListPanel label="用户行为明细"><ListToolbar embedded refresh={read.refresh} loading={read.loading} actions={canAuditAccess(profile, "export") && <Button size="sm" variant="outline" disabled={exporting||!data||!!read.error} onClick={()=>void exportUsers()}>{exporting?"正在导出…":"导出 CSV"}</Button>}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setPage(1); }}><FilterField label="账号"><Input value={query} placeholder="搜索账号编号" onChange={event => setQuery(event.target.value)} /></FilterField><Button size="sm" type="submit" variant="outline">查询</Button></form>
      <FilterField label="云检测 / 实时护栏"><SelectControl value={risk} onValueChange={value => { setRisk(value); setPage(1); }}><option value="all">全部账号</option><option value="risk">云检测有风险</option>{canSeeRealtime && <option value="realtime">实时护栏命中</option>}</SelectControl></FilterField>
    </ListToolbar>

      <DataTable tableLabel="用户安全行为列表" rows={items} columns={table.visibleColumns} columnEditor={table.editor} sizing={table.sizing} rowOffset={(page-1)*size} rowKey={item=>JSON.stringify([item.tenant_id,item.account_id])} loading={read.loading && !read.data} empty={!data ? <span /> : <div className="grid min-h-36 justify-items-center content-center gap-3 text-center"><p className="text-sm">{!data?'数据待读取':participants===0&&!search&&risk==='all'?'暂无已关联用户数据':'没有符合条件的账号'}</p>{data&&participants===0&&!search&&risk==='all'&&<Button variant="outline" size="sm" asChild><Link to="/$module" params={{module:'content-audits'}} search={{tab:"conversation"}}>查看审计记录</Link></Button>}</div>} />
      {data && <ListPagination page={page} pageSize={size} lastVisitedPage={Math.max(1,Math.ceil(Number(data.total)/size))} count={items.length} total={Number(data.total)} loading={read.loading} hasPrevious={page > 1} hasNext={page * size < Number(data.total)} onPageChange={setPage} onPageSizeChange={value => { setSize(value); setPage(1); }} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} />}
    </ListPanel>
    {selected && detailMode === demo && <UserBehaviorDetail key={str(selected.tenant_id) + ":" + str(selected.account_id)} account={selected} range={range} close={() => { setSelected(undefined); patchQuery({account_id: undefined, tenant_id: undefined}); }} />}
  </>;
}
