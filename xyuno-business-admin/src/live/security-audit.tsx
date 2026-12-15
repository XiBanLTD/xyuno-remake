import { canReviewRisk, RiskReviewsPage } from './security-audit-risk-reviews';
import { auditRequestStage } from "../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/security-audit-services.mjs";
import { AuditRiskTag, auditRecordSource } from './security-audit-badges';
import { RequestNotification } from "@/live/shared/lists/request-notification";
import { toast } from "sonner";
import { SecurityAuditLocalHealth } from "./security-audit-local-health";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { defaultTablePageSize, DeferredLoading, FilterField, ListPanel, SelectControl, DataTable, type DataColumn } from "@xinyuzhou/admin-ui";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { Badge } from "@/components/shared/ui";
import { Badge as AuditBadge } from "@/components/ui/badge";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { useTableColumns } from "@/lib/table-columns";
import { ApiError, adminRequest, object, rows, str, type Row } from "./infra/api";
import { useAuditData, useAuditDemo } from "./security-audit-data";
import { useQuery } from "./infra/query";
import { useAdmin } from "./auth/session";
import { ListToolbar } from "./shared/lists/list-toolbar";
import { ListPagination } from "./shared/lists/list-pagination";
import { AuditOverview, auditDimensions, type AuditDimension, type AuditScenario } from "./security-audit-dashboard";
import { SecurityAuditSyncHealth } from "./security-audit-sync-health";
import { AuditScopeInfo } from "./security-audit-info";
import { downloadAuditCsv } from "./security-audit-export";
import { beijingDay, shiftDay } from "./security-audit-date";
import { AuditUsersPage } from "./security-audit-users";
import { AuditRecordDetailContent } from "./security-audit-record-detail";

const base = "product/security-audit";
const display = (value: unknown) => value == null || value === "" ? "—" : str(value);
const time = (value: unknown) => value ? new Date(str(value)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "尚无记录";
const syncNames: Record<string, string> = { idle: "空闲", running: "同步中", failed: "同步失败", window_split: "已细分查询时间段", window_complete: "当前时间段已同步", page_complete: "本批次已同步", not_configured: "服务端凭据未配置" };
const syncErrors: Record<string, string> = {
  scan_sync_failed: "历史结果同步未完成，请稍后刷新并核对同步状态。",
  scan_query_unavailable: "检测服务暂不可用，请稍后重试或检查服务端接入配置。",
  scan_query_rejected: "检测服务拒绝了查询，请检查服务端凭据和只读查询权限。",
  incomplete_provider_page: "供应商返回的分页记录不完整，已保留同步位置，请核实后继续。",
  invalid_provider_record: "供应商记录缺少必要信息，未推进同步位置，请联系管理员核实。",
  window_capacity_exceeded: "同一秒的记录达到查询上限，请联系管理员核实历史数据完整性。",
  invalid_audit_links: "本地关联证据存在冲突，请联系管理员核实，避免错误归属。",
};
const reviewTone = (status: unknown): import('@xinyuzhou/admin-ui').BadgeTone => ({ approved: 'success', rejected: 'danger', pending: 'warning' } as const)[str(status)] ?? 'neutral';
const reviewStatusName = (row: Row) => ({ approved: "已通过", rejected: "已拒绝", pending: "待审核", cancelled: "已取消" }[str(object(row.raw).status)] || "状态未确认");
const auditServiceName = (code: unknown) => str(code) === "card_publication_review" ? "发布审核" : str(code) === "card_security_check" ? "卡片内容审核" : auditRequestStage(str(code)) !== "unknown" ? "AI 安全护栏" : "其他检测";
const auditSceneName = (code: unknown) => str(code) === "card_publication_review" ? "卡片发布审核" : str(code) === "card_security_check" ? "卡片内容" : auditRequestStage(str(code)) === "input" ? "用户输入" : auditRequestStage(str(code)) === "output" ? "模型输出" : "环节未确认";
function AuditAssociationTag({ linked }: { linked: boolean }) {
  return <AuditBadge tone={linked ? "success" : "neutral"}>{linked ? "已关联" : "未关联"}</AuditBadge>;
}
function SettingsLink() {
  return <Button variant="outline" size="sm" asChild><Link to="/$module" params={{ module: "audit-settings" }} search={{}}>查看接入设置</Link></Button>;
}
function useAuditRead(path: string) { return useAuditData(path, path === "/settings"); }

function ReadState({ read }: { read: ReturnType<typeof useAuditRead> }) {
  return <><RequestNotification message={read.error} retained={!!read.data} onRetry={read.refresh} />
    {read.loading && !read.data && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取审计数据…</p></DeferredLoading>}</>;
}


export function AuditDashboardPage() {
  const today = beijingDay();
  const [query, patchQuery] = useQuery();
  const validDay = (value: string | undefined) => /^\d{4}-\d{2}-\d{2}$/.test(value || "") && Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
  const end = validDay(query.end_date) && query.end_date <= today ? query.end_date : today;
  const start = validDay(query.start_date) && query.start_date <= end && query.start_date >= shiftDay(end, -89) ? query.start_date : shiftDay(end, -29);
  const [range, setRange] = useState({ start, end });
  const [dimension, updateDimension] = useState<AuditDimension>(() => auditDimensions.some(item => item.id === query.dimension) ? query.dimension as AuditDimension : "all");
  const [scenario, updateScenario] = useState<AuditScenario>(() => ["input", "output", "card"].includes(query.scenario) ? query.scenario as AuditScenario : "all");
  const setDimension = (value: AuditDimension) => { updateDimension(value); patchQuery({ dimension: value }); };
  const setScenario = (value: AuditScenario) => { updateScenario(value); patchQuery({ scenario: value }); };
  const read = useAuditRead("/dashboard?dimension=" + encodeURIComponent(dimension) + "&scenario=" + encodeURIComponent(scenario) + "&start_date=" + range.start + "&end_date=" + range.end);
  return <>
    <ListToolbar embedded refresh={read.refresh} loading={read.loading}><DatePicker required label="开始日期" value={range.start} min={shiftDay(range.end, -89)} max={range.end} onChange={start => { setRange({ ...range, start }); patchQuery({ start_date: start, end_date: range.end }); }} /><span className="text-muted-foreground" aria-hidden="true">—</span><DatePicker required label="结束日期" value={range.end} min={range.start} max={shiftDay(range.start, 89) < today ? shiftDay(range.start, 89) : today} onChange={end => { setRange({ ...range, end }); patchQuery({ start_date: range.start, end_date: end }); }} /><AuditScopeInfo label="日期范围说明"><p>按北京时间自然日统计，包含开始和结束日期，最多查询 90 天。</p></AuditScopeInfo></ListToolbar>
    <ReadState read={read} /><AuditOverview data={read.data} dimension={dimension} onDimensionChange={setDimension} scenario={scenario} onScenarioChange={setScenario} loading={read.loading} />
  </>;
}

function RecordDetail({ id, close }: { id: string; close: () => void }) {
  const read = useAuditRead("/records/" + encodeURIComponent(id));
  const record = read.data;
  const {profile}=useAdmin();
  const [query,patchQuery]=useQuery();
  return <GuardedDialog title="检测结果详情" onClose={close} wide scrollBody initialFocus="title" showCloseButton={false} footer={<Button variant="outline" onClick={close}>关闭</Button>}>
    <ReadState read={read} />
    {record && object(record.raw).source==='realtime_guardrail' && canReviewRisk(profile) && <Button variant="outline" onClick={()=>patchQuery({tab:'risk',audit_record_id:str(record.id),audit_return_tab:query.tab==='card'?'card':'conversation',record_id:undefined})}>查看对应风险复核</Button>}
    {record && <AuditRecordDetailContent record={record} serviceName={auditServiceName(record.service_code)} sceneName={auditSceneName(record.service_code)} reviewStatus={reviewStatusName(record)} riskTag={<AuditRiskTag value={record.risk_level} />} associationTag={<AuditAssociationTag linked={!!record.account_id} />} />}
  </GuardedDialog>;
}
function AuditRecords({ kind }: { kind: "card" | "conversation" }) {
  const [routeQuery, patchQuery] = useQuery();
  const demo = useAuditDemo();
  const { token } = useAdmin();
  const [exporting, setExporting] = useState(false);

  const exportLock = useRef(false);
  const scope = kind === "conversation" ? "conversation_content" : "card";
  const [q, setQ] = useState(routeQuery.audit_q || "");
  const [search, setSearch] = useState(routeQuery.audit_q || "");
  const [linked, setLinked] = useState(routeQuery.audit_linked || "");
  const [risk, setRisk] = useState(routeQuery.audit_risk || "");
  const [page, setPage] = useState(Number(routeQuery.audit_page) || 1);
  const [size, setSize] = useState<number>(Number(routeQuery.audit_size) || defaultTablePageSize);
  const [selected, setSelected] = useState("");
  const [detailMode, setDetailMode] = useState(demo);
  useEffect(() => { patchQuery({audit_q:search||undefined,audit_linked:linked||undefined,audit_risk:risk||undefined,audit_page:String(page),audit_size:String(size)}); }, [search,linked,risk,page,size]);
  useEffect(() => {
    setDetailMode(demo); setSelected(routeQuery.record_id || "");
  }, [routeQuery.record_id, kind]);
  const sourceMode = useRef(demo);
  useEffect(() => {
    if (sourceMode.current !== demo) {
      sourceMode.current = demo;
      if (routeQuery.record_id) patchQuery({ record_id: undefined });
    }
  }, [demo, routeQuery.record_id, patchQuery]);
  function closeDetail() { setSelected(""); if (routeQuery.record_id) patchQuery({ record_id: undefined }); }
  const params = new URLSearchParams({ kind: scope, page: String(page), page_size: String(size) });
  if (search) params.set("q", search);
  if (linked) params.set("linked", linked);
  if (risk) params.set("risk_level", risk);
  const read = useAuditRead("/records?" + params);
  const items = rows(read.data?.items);
  async function exportRecords() {
    if (exportLock.current) return;
    exportLock.current = true; setExporting(true);
    const query = new URLSearchParams(params); query.delete("page"); query.delete("page_size");
    try { const count = await downloadAuditCsv(token, "/records/export?" + query, demo); toast.success(`已导出 ${count} 条记录`); }
    catch (error) { toast.error((error as Error).message); }
    finally { exportLock.current = false; setExporting(false); }
  }
  const columns: DataColumn<Row>[] = [
    { id: "source", header: "记录来源", defaultWidth: 110, cell: row => auditRecordSource(row) },
    { id: "user", header: "用户", defaultWidth: 140, cell: row => display(row.account_id) },
    { id: "object", header: "对象", cell: row => row.card_id || row.conversation_id ? display(row.card_id || row.conversation_id) : "未关联对象" },
    { id: "service", header: "检测服务", defaultWidth: 150, cell: row => auditServiceName(row.service_code) },
    ...(kind === "conversation" ? [{ id: "scene", header: "审核场景", defaultWidth: 90, cell: (row: Row) => object(row.raw).input_attribution === "mixed_context" ? "混合上下文" : auditSceneName(row.service_code) }] : []),
    { id: "risk", header: kind === "card" ? "发布审核状态" : "风险等级", defaultWidth: 100, cell: row => kind === "card" ? <Badge tone={reviewTone(object(row.raw).status)}>{reviewStatusName(row)}</Badge> : <AuditRiskTag value={row.risk_level} /> },
    { id: "association", header: "关联状态", defaultWidth: 100, cell: row => <AuditAssociationTag linked={!!row.account_id} /> },
    { id: "time", header: kind === "card" ? "申请时间" : "检测时间", defaultWidth: 170, cell: row => time(row.request_time) },
    { id: "actions", header: "操作", defaultWidth: 96, fixed: true, cell: row => <Button variant="ghost" size="sm" onClick={() => { setDetailMode(demo); setSelected(str(row.id)); }}>查看详情</Button> },
  ];
  const prefs = useTableColumns("business", "audit-records:v2:" + kind, columns);
  return <>

    <ListPanel label="检测记录">
    <ListToolbar embedded refresh={read.refresh} loading={read.loading} actions={<><Button size="sm" variant="outline" disabled={exporting || !read.data} onClick={exportRecords}>{exporting ? "导出中…" : "导出 CSV"}</Button><SettingsLink /></>}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setSearch(q.trim()); setPage(1); }}>
        <FilterField label="记录搜索"><Input value={q} onChange={event => setQ(event.target.value)} placeholder="请求编号或关联对象" /></FilterField><Button type="submit" variant="outline">查询</Button>
      </form>
      <FilterField label="关联状态"><SelectControl value={linked} onValueChange={value => { setLinked(value); setPage(1); }}><option value="">全部</option><option value="true">已关联</option><option value="false">未关联</option></SelectControl></FilterField>
      {kind !== "card" && <FilterField label="风险等级"><SelectControl value={risk} onValueChange={value => { setRisk(value); setPage(1); }}><option value="">全部</option><option value="none">无风险</option><option value="low">低风险</option><option value="medium">中风险</option><option value="high">高风险</option></SelectControl></FilterField>}
    </ListToolbar>
    <ReadState read={read} />
      <DataTable tableLabel="检测记录" columns={prefs.visibleColumns} sizing={prefs.sizing} columnEditor={prefs.editor} rows={items} rowKey={row => str(row.id)} rowOffset={(page - 1) * size}
        loading={read.loading && !read.data ? <DeferredLoading><p className="py-6 text-sm text-muted-foreground">正在读取检测记录…</p></DeferredLoading> : undefined}
        empty={!read.data ? <span /> : <p role="status" className="py-8 text-center text-sm text-muted-foreground">{search || linked || risk ? "没有符合条件的检测记录" : "暂无已同步的检测记录"}</p>} />
      <ListPagination page={page} pageSize={size} count={items.length} total={read.data ? Number(read.data.total) : undefined} loading={read.loading} hasPrevious={page > 1} hasNext={!!read.data && page * size < Number(read.data.total)} onPageChange={setPage} onPageSizeChange={value => { setSize(value); setPage(1); }} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} />

    </ListPanel>{selected && detailMode === demo && <RecordDetail key={String(demo) + selected} id={selected} close={closeDetail} />}
  </>;
}
export function UserContentAuditsPage() {
  const [query, patchQuery] = useQuery();
  const tab = query.tab === "risk" ? "risk" : query.tab === "conversation" ? "conversation" : "card";
  return <Tabs value={tab} onValueChange={value => patchQuery({ tab: value, record_id: undefined, audit_q:undefined, audit_linked:undefined, audit_risk:undefined, audit_page:undefined, audit_size:undefined, audit_record_id:undefined, audit_return_tab:undefined })} className="gap-4">
    <TabsList aria-label="用户内容审计类型">
      <TabsTrigger value="card">卡片审计</TabsTrigger>
      <TabsTrigger value="conversation">用户对话审计</TabsTrigger>
      <TabsTrigger value="risk">风险复核工单</TabsTrigger>
    </TabsList>
    <TabsContent value={tab} key={tab}>{tab === "risk" ? <RiskReviewsPage /> : <AuditRecords kind={tab} />}</TabsContent>
  </Tabs>;
}
export function CardAuditsPage() { return <AuditRecords kind="card" />; }
export function ConversationAuditsPage() { return <AuditRecords kind="conversation" />; }
export function UserSafetyPage() { return <AuditUsersPage />; }

const auditIntervalPresets = [1, 5, 10, 15, 30, 60, 120, 360, 720, 1440];
type AuditConfig = { enabled: boolean; start_at: string; interval_minutes: number; schedule_mode: "interval" | "daily"; daily_time: string };
function configOf(data: Row): AuditConfig { return { enabled: data.enabled === true, start_at: str(data.start_at), interval_minutes: Number(data.interval_minutes), schedule_mode: data.schedule_mode === "daily" ? "daily" : "interval", daily_time: str(data.daily_time) || "02:00" }; }
function beijingInput(value: string) { return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 19).replace("T", " "); }
function parseBeijingInput(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return;
  const parsed = Date.parse(value.replace(" ", "T") + "+08:00");
  if (!Number.isFinite(parsed)) return;
  const iso = new Date(parsed).toISOString();
  if (beijingInput(iso) !== value) return;
  return iso;
}
function configSignature(config: AuditConfig) { return JSON.stringify({ ...config, start_at: Date.parse(config.start_at) }); }
function SettingsDialog({ data, close, saved, demo }: { data: Row; close: () => void; saved: () => void; demo: boolean }) {
  const { token } = useAdmin();
  const initial = configOf(data);
  const [config, setConfig] = useState(initial);
  const [startText, setStartText] = useState(() => beijingInput(initial.start_at));
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const dirty = configSignature(initial) !== configSignature(config) || startText !== beijingInput(initial.start_at);
  async function submit() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      if (unknown) {
        const current = await adminRequest(token, base + "/settings");
        if (configSignature(configOf(current)) === configSignature(config)) { saved(); return; }
        setError("当前配置与提交内容不同。请核对下列输入并联系管理员确认原请求；为避免覆盖，不会自动重试。");
      } else {
        if (!parseBeijingInput(startText) || Date.parse(config.start_at) > Date.now()) throw new Error("请输入有效的历史起始时间，格式为 YYYY-MM-DD HH:mm:ss（北京时间）。");
        if (!Number.isInteger(config.interval_minutes) || config.interval_minutes < 1 || config.interval_minutes > 1440) throw new Error("同步间隔须为 1 至 1440 分钟。");
        if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(config.daily_time)) throw new Error("每日同步时间须为北京时间 HH:mm。");
        await adminRequest(token, base + "/settings", "PATCH", { revision: data.revision, ...config });
        saved();
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.uncertain && failure.status !== 409) setUnknown(true);
      if (failure instanceof ApiError && failure.status === 409) setConflict(true);
      setError((failure as Error).message);
    } finally { lock.current = false; setBusy(false); }
  }
  return <GuardedDialog title="编辑同步设置" onClose={close} dirty={dirty} busy={busy || unknown} footer={<Button disabled={busy || !dirty || conflict} onClick={submit}>{busy ? "处理中…" : unknown ? "核实配置结果" : "保存设置"}</Button>}>
    <label className="admin-form-field"><span>自动同步</span><SelectControl value={String(config.enabled)} disabled={busy || unknown} onValueChange={value => setConfig({ ...config, enabled: value === "true" })}><option value="false">暂停</option><option value="true">启用</option></SelectControl></label>
    <label className="admin-form-field"><span>同步模式</span><SelectControl aria-label="同步模式" value={config.schedule_mode} disabled={busy || unknown} onValueChange={value => setConfig({ ...config, schedule_mode: value as AuditConfig["schedule_mode"] })}><option value="interval">按分钟间隔</option><option value="daily">每天定时</option></SelectControl></label>
    {config.schedule_mode === "daily" && <label className="admin-form-field"><span>每日同步时间（北京时间）</span><span className="admin-form-control grid gap-1.5"><Input type="time" step={60} value={config.daily_time} disabled={busy || unknown} onChange={event => setConfig({ ...config, daily_time: event.target.value })} /><span className="text-xs text-muted-foreground">到点后持续同步至追平，再等待下次每日时刻。暂停期间不自动同步。</span></span></label>}
    {config.schedule_mode === "interval" && <div className="admin-form-field"><label htmlFor="audit-interval">追平后检查间隔（分钟）</label><div className="admin-form-control grid gap-1.5">
      <div className="grid gap-2 sm:grid-cols-2"><SelectControl aria-label="常用检查间隔" value={String(config.interval_minutes)} disabled={busy || unknown} onValueChange={value => setConfig({ ...config, interval_minutes: Number(value) })}>{!auditIntervalPresets.includes(config.interval_minutes) && <option value={String(config.interval_minutes)}>自定义</option>}{auditIntervalPresets.map(minutes => <option key={minutes} value={String(minutes)}>{minutes} 分钟</option>)}</SelectControl><Input id="audit-interval" type="number" min={1} max={1440} step={1} value={config.interval_minutes} disabled={busy || unknown} aria-describedby="audit-interval-help" onChange={event => setConfig({ ...config, interval_minutes: Number(event.target.value) })} /></div>
      <p id="audit-interval-help" className="text-xs text-muted-foreground">可选常用值或直接输入 1–1440 的整数。启用后先持续补同步历史结果，追平后按此间隔检查新增结果。</p>
    </div></div>}
    <details className="grid gap-3"><summary className="cursor-pointer text-sm font-medium">高级设置：历史同步起点</summary><div className="mt-3">
    <label className="admin-form-field"><span>历史起始时间</span><span className="admin-form-control grid gap-1.5"><Input value={startText} disabled={busy || unknown} placeholder="YYYY-MM-DD HH:mm:ss" aria-describedby="audit-start-help" onChange={event => { const value = event.target.value; setStartText(value); setConfig({ ...config, start_at: value === beijingInput(initial.start_at) ? initial.start_at : parseBeijingInput(value) || value }); }} /><span id="audit-start-help" className="text-xs text-muted-foreground">从该时间开始补同步历史检测结果，并非每天的执行时刻。修改后将重置同步进度，从新起点重新读取。北京时间，格式：YYYY-MM-DD HH:mm:ss</span></span></label>
    </div></details>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{unknown && <p role="status" className="text-sm">保存结果待确认。请核实当前配置，勿重复提交。</p>}{conflict && <p role="status" className="text-sm">配置版本已变化。请关闭后刷新页面，核对最新配置再编辑。</p>}
  </GuardedDialog>;
}
export function AuditSettingsPage() {
  const demo = useAuditDemo();
  const read = useAuditRead("/settings");
  const { token, target } = useAdmin();
  const [editing, setEditing] = useState(false);
  const [action, setAction] = useState<"sync" | "connection-check">();
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [message, setMessage] = useState("");
  const [checkedAt, setCheckedAt] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [, updateLocal] = useState(0);
  const refreshLocal = () => updateLocal(value => value + 1);
  useEffect(() => { setEditing(false); setAction(undefined); setMessage(""); setCheckedAt(""); }, [demo]);
  const lock = useRef(false);
  async function run() {
    if (!action || lock.current) return;
    lock.current = true; setBusy(true); setMessage("");
    try {
      if (unknown) {
        const current = await adminRequest(token, base + "/settings");
        read.replace(current);
        if (object(current.state).status === "running") { setMessage("原同步仍在进行，请稍后继续核实。"); return; }
        setMessage("已重新读取同步状态，请核对最近成功时间、水位及错误信息。此次未再次触发同步。");
        setUnknown(false); setAction(undefined); return;
      }
      const result = await adminRequest(token, base + "/" + action, "POST", {});
      if (action === "connection-check") { setCheckedAt(str(result.checked_at)); setConnectionError(""); }
      setMessage(action === "sync" ? `本次处理 ${display(result.processed)} 条记录，状态：${syncNames[str(result.status)] || display(result.status)}。` : `连接验证成功 · ${time(result.checked_at)}`);
      setAction(undefined); read.refresh();
    } catch (failure) {
      if (failure instanceof ApiError && failure.uncertain) setUnknown(true);
      if (action === "connection-check") setConnectionError((failure as Error).message);
      toast.error((failure as Error).message);
    } finally { lock.current = false; setBusy(false); }
  }
  const data = read.data;
  const state = object(data?.state);
  const health = object(data?.health);
  const rehearsal = object(data?.data_source).kind === 'local_rehearsal';
  const dataset = object(data?.dataset);
  const configured = data?.credential_configured === true;
  const scheduler = health.scheduler_enabled === true;
  const syncStatus = rehearsal ? "本地数据已归集" : !data ? "状态待读取" : !configured ? "等待配置凭据" : state.status === "running" ? "同步中" : state.status === "failed" ? "同步失败" : !data.enabled ? "自动同步已暂停" : state.last_success_at ? "等待下次调度" : "等待首次同步";
  const canAct = !rehearsal && configured && (target.version === "v1");
  const verifiedAt = rehearsal ? "" : checkedAt || str(data?.checked_at) || str(state.last_success_at);
  const verification = rehearsal ? "本地数据集，未验证云连接" : connectionError ? "最近验证失败" : checkedAt || data?.checked_at ? "验证成功" : state.last_success_at ? "最近同步已验证连接" : "尚未验证";
  const progress = rehearsal ? "本地数据导入完成，云端同步未执行" : state.window_start && state.window_end ? `${time(state.window_start)} — ${time(state.window_end)} · 第 ${display(state.next_page)} 页` : state.watermark ? "已完成上次查询范围" : state.last_success_at ? "已完成上次查询，暂无水位" : "等待首次同步";
  const taskRows: Row[] = data ? [{ id: "current-sync", name: rehearsal ? "本地审计归集" : "历史结果同步", status: syncStatus, position: rehearsal ? time(dataset.observed_end) : state.watermark ? time(state.watermark) : "暂无已完成水位", batch: state.next_page, last_success: time(state.last_success_at), last_error: state.last_error, progress: null }] : [];
  const taskColumns: DataColumn<Row>[] = [
    { id: "task", header: "同步任务", defaultWidth: 160, cell: row => str(row.name) },
    { id: "status", header: "状态", defaultWidth: 120, cell: row => <Badge tone={rehearsal ? "neutral" : !configured ? "warning" : state.status === "running" ? "info" : state.status === "failed" ? "danger" : "neutral"}>{str(row.status)}</Badge> },
    { id: "progress", header: "处理进度", cell: () => <span className="text-xs">{progress}</span> },
    { id: "position", header: rehearsal ? "最新记录时间" : "已同步至", defaultWidth: 180, cell: row => str(row.position) },
    { id: "last", header: rehearsal ? "最近本地导入" : "最近成功", defaultWidth: 180, cell: row => str(row.last_success) },
    { id: "failure", header: "失败原因", defaultWidth: 220, cell: row => {
      if (!row.last_error) return "-";
      const reason = syncErrors[str(row.last_error)] || "同步未完成，请稍后刷新或检查接入配置。";
      return <span className="line-clamp-2 break-words" title={reason}>{reason.split(/[，。]/)[0]}</span>;
    } },
  ];
  const tasks = useTableColumns("business", "audit-sync-tasks", taskColumns);
  return <>
    <ReadState read={read} />
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-3 xl:items-stretch">
      <div className="grid min-w-0 gap-4 xl:col-span-2">
        <ListPanel label="连接概况">
          <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><h2 className="font-semibold">连接概况</h2><AuditScopeInfo label="接入说明"><p>仅读取已有检测结果，不重新送审卡片或对话；检出风险不代表实际拦截。</p><p>每批最多 100 条，追平后按设定间隔检查；暂停时可手动同步一批。</p><p>只读凭据由服务端管理，配置完成后单独验证连接。</p></AuditScopeInfo></div><div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="outline" disabled={!canAct || busy} onClick={() => { { setAction("connection-check"); setMessage(""); } }}>{busy ? "处理中…" : "验证连接"}</Button><Button size="sm" variant="outline" disabled={read.loading || busy} onClick={() => { read.refresh(); refreshLocal(); }}>刷新</Button></div></div>
          <dl className="grid gap-4 sm:grid-cols-2">{[["检测服务", rehearsal ? "历史记录与脱敏模拟" : "阿里云 AI 安全护栏"], ["服务地域", "华东 2（上海）"], ["接入方式", rehearsal ? "独立本地库 · 只读浏览" : "历史检测结果 · 只读查询"], ["凭据状态", !data ? "状态待读取" : configured ? "已配置" : rehearsal ? "未配置 · 本地浏览无需凭据" : "未配置"], ["最近验证结果", verification], ["最近连接成功时间", time(verifiedAt)]].map(([label, value]) => <div key={label} className="grid gap-1"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm font-medium">{label === "凭据状态" || label === "最近验证结果" ? <Badge tone={label === "凭据状态" ? configured ? "success" : rehearsal || !data ? "neutral" : "warning" : connectionError ? "danger" : !rehearsal && verifiedAt ? "success" : "neutral"}>{value}</Badge> : value}</dd></div>)}</dl>
          {data && !rehearsal && !configured && <div className="grid gap-3 rounded-lg border border-warning/25 bg-warning/5 p-4"><p className="text-sm font-medium">完成服务端配置后即可开始同步</p><ol className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-3">{["配置只读访问凭据", "重新启动审计服务", "验证连接并启用调度"].map((step, index) => <li key={step} className="flex items-center gap-2"><span className="grid size-5 shrink-0 place-items-center rounded-full border bg-background text-foreground">{index + 1}</span>{step}</li>)}</ol><details className="text-xs"><summary className="cursor-pointer text-primary">查看配置指引</summary><div className="mt-3 grid gap-2 leading-6 text-muted-foreground"><p>请管理员在服务端配置阿里云只读访问凭据，重启服务后点击「验证连接」。凭据不通过此页面录入。</p><p className="break-all font-mono">ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET</p><p>临时凭据还需配置 ALIBABA_CLOUD_SECURITY_TOKEN；也可使用对应的 _FILE 文件配置。仅需历史结果查询权限。</p></div></details></div>}
          {rehearsal && <div className="grid gap-3 border-t pt-4"><div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[["本地记录总量", dataset.total], ["历史记录", dataset.historical_count], ["脱敏模拟", dataset.synthetic_count], ["其他来源", dataset.other_count]].map(([label, value]) => <div key={String(label)}><p className="text-xs text-muted-foreground">{String(label)}</p><p className="mt-1 text-lg font-semibold">{value == null ? "—" : Number(value).toLocaleString("zh-CN")}</p></div>)}</div></div>}
        </ListPanel>
        <ListPanel label="同步调度">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-semibold">同步调度</h2></div><Button size="sm" variant="outline" disabled={!data || rehearsal || busy} onClick={() => setEditing(true)}>编辑同步设置</Button></div>
          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4"><div className="min-w-0 rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">自动同步</p><p className="mt-2 text-base font-semibold">{!data ? "—" : rehearsal ? "本地模式不调度" : data.enabled ? "已启用" : "已暂停"}</p></div><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">{data?.schedule_mode === "daily" ? "每天定时 · 北京时间" : "追平后检查间隔"}</p><p className="mt-2 text-base font-semibold">{data?.schedule_mode === "daily" ? display(data.daily_time) : <>{display(data?.interval_minutes)}<span className="ml-1 text-xs font-normal">分钟</span></>}</p></div><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">历史起点 · 北京时间</p><p className="mt-2 break-words text-sm font-semibold">{data ? beijingInput(str(data.start_at)) : "—"}</p></div><div className="min-w-0 rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">下次调度</p><p className="mt-2 break-words text-sm font-semibold">{data?.enabled && configured && scheduler && health.next_run_at ? time(health.next_run_at) : "—"}</p></div></div>
        </ListPanel>
      </div>
      <div className="min-w-0 xl:[&>section]:flex xl:[&>section]:h-full xl:[&>section]:flex-col">
      <ListPanel label="运行健康"><div className="flex items-center justify-between gap-2"><h2 className="font-semibold">运行健康</h2></div>
        {rehearsal ? <SecurityAuditLocalHealth items={rows(dataset.daily)} /> : <SecurityAuditSyncHealth items={rows(data?.sync_trend)} fillHeight />}
        <dl className="grid gap-3 sm:grid-cols-2">
          {[[rehearsal ? "最近本地导入" : "最近成功同步", time(state.last_success_at)], [rehearsal ? "最新本地记录时间" : "数据同步至", time(rehearsal ? dataset.observed_end : state.watermark)]].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words text-sm font-medium">{value}</dd></div>)}
          <div className="min-w-0 border-t pt-3 sm:col-span-2"><dt className="text-xs text-muted-foreground">{rehearsal ? "归集状态" : "同步进度"}</dt><dd className="mt-1 break-words text-sm font-medium">{progress}</dd></div>
          {state.status === "running" && state.window_start && Number(state.next_page) > 0 && <div className="min-w-0 border-t pt-3 sm:col-span-2"><dt className="text-xs text-muted-foreground">当前读取批次</dt><dd className="mt-1 text-sm font-medium">第 {display(state.next_page)} 页</dd></div>}
        </dl>
        {state.last_error && <div role="status" className="rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-xs leading-6 text-destructive">{syncErrors[str(state.last_error)] || "同步未完成，请稍后刷新或检查接入配置。"}</div>}
      </ListPanel>
      </div>
    </div>
    <ListPanel label="同步任务"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-semibold">同步任务</h2><Button size="sm" disabled={!canAct || busy || state.status === "running"} onClick={() => { { setAction("sync"); setMessage(""); } }}>同步一批历史结果</Button></div><DataTable tableLabel="同步任务" columns={tasks.visibleColumns} sizing={tasks.sizing} columnEditor={tasks.editor} rows={taskRows} rowKey={row => str(row.id)} rowOffset={undefined} showRowNumber={false} empty={data ? <p className="py-6 text-sm text-muted-foreground">尚无同步任务</p> : <span />} /></ListPanel>
    {message && !action && <p role="status" className="rounded-lg border bg-muted/20 px-4 py-3 text-sm">{message}</p>}

    {editing && data && <SettingsDialog demo={demo} data={data} close={() => setEditing(false)} saved={() => { setEditing(false); setMessage("同步设置已保存"); read.refresh(); refreshLocal(); }} />}
    {action && <GuardedDialog title={action === "sync" ? "同步历史检测结果" : "验证阿里云连接"} busy={busy || unknown} onClose={() => setAction(undefined)} footer={<Button disabled={busy} onClick={run}>{busy ? "处理中…" : unknown ? "核实同步状态" : "确认执行"}</Button>}><p className="text-sm leading-6">{unknown ? "请求结果待确认。请先核实服务端同步状态；系统不会自动重试。" : action === "sync" ? "从服务端保存的同步位置读取一批历史结果，不改变供应商规则，也不触发内容检测。" : "通过只读查询验证服务端凭据与访问权限，不发起内容检测。"}</p>{message && <p role="alert" className="text-sm text-destructive">{message}</p>}</GuardedDialog>}
  </>;
}
