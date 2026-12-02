import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { DeferredLoading, FilterField, ListPanel, SelectControl, DataTable, type DataColumn } from "@xinyuzhou/admin-ui";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { Badge } from "@/components/shared/ui";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { useTableColumns } from "@/lib/table-columns";
import { ApiError, adminRequest, object, rows, str, type Row } from "./infra/api";
import { auditDemoCommand, auditDemoRead } from "./security-audit-demo";
import { useAuditData, useAuditDemo } from "./security-audit-data";
import { useQuery } from "./infra/query";
import { useAdmin } from "./auth/session";
import { ListToolbar } from "./shared/lists/list-toolbar";
import { ListPagination } from "./shared/lists/list-pagination";
import { AuditOverview, type AuditDimension, type AuditScenario } from "./security-audit-dashboard";
import { SecurityAuditSyncHealth } from "./security-audit-sync-health";
import { AuditScopeInfo } from "./security-audit-info";
import { downloadAuditCsv } from "./security-audit-export";
import { AuditUsersPage } from "./security-audit-users";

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
const riskNames: Record<string, string> = { none: "无风险", low: "低风险", medium: "中风险", high: "高风险" };
const auditServiceName = (code: unknown) => str(code) === "card_security_check" ? "卡片内容审核" : ["query_security_check", "query_security_check_pro", "response_security_check", "response_security_check_pro"].includes(str(code)) ? "AI 安全护栏" : "其他检测";
const auditSceneName = (code: unknown) => str(code) === "card_security_check" ? "卡片内容" : ["query_security_check", "query_security_check_pro"].includes(str(code)) ? "用户输入" : ["response_security_check", "response_security_check_pro"].includes(str(code)) ? "模型输出" : "环节未确认";
const riskName = (value: unknown) => riskNames[str(value)] || display(value);
function SettingsLink() {
  return <Button variant="outline" size="sm" asChild><Link to="/$module" params={{ module: "audit-settings" }} search={{}}>查看接入设置</Link></Button>;
}
function useAuditRead(path: string) { return useAuditData(path, path === "/settings"); }

function ReadState({ read }: { read: ReturnType<typeof useAuditRead> }) {
  return <>{read.error && <p role="alert" className="text-sm text-destructive">{read.error}</p>}
    {read.loading && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取审计数据…</p></DeferredLoading>}</>;
}
const beijingDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const shiftDay = (day: string, offset: number) => new Date(Date.parse(day + "T00:00:00Z") + offset * 86400000).toISOString().slice(0, 10);

export function AuditDashboardPage() {
  const demo = useAuditDemo();
  const today = beijingDay();
  const [range, setRange] = useState(() => ({ start: shiftDay(today, -29), end: today }));
  const [dimension, setDimension] = useState<AuditDimension>("all");
  const [scenario, setScenario] = useState<AuditScenario>("all");
  useEffect(() => { setDimension("all"); setScenario("all"); }, [demo]);
  const read = useAuditRead("/dashboard?dimension=" + encodeURIComponent(dimension) + "&scenario=" + encodeURIComponent(scenario) + "&start_date=" + range.start + "&end_date=" + range.end);
  return <>
    <ListToolbar embedded refresh={read.refresh} loading={read.loading}><DatePicker required label="开始日期" value={range.start} min={shiftDay(range.end, -89)} max={range.end} onChange={start => setRange(value => ({ ...value, start }))} /><span className="text-muted-foreground" aria-hidden="true">—</span><DatePicker required label="结束日期" value={range.end} min={range.start} max={shiftDay(range.start, 89) < today ? shiftDay(range.start, 89) : today} onChange={end => setRange(value => ({ ...value, end }))} /><AuditScopeInfo label="日期范围说明"><p>按北京时间自然日统计，包含开始和结束日期，最多查询 90 天。</p></AuditScopeInfo></ListToolbar>
    <ReadState read={read} /><AuditOverview data={read.data} dimension={dimension} onDimensionChange={setDimension} scenario={scenario} onScenarioChange={setScenario} loading={read.loading} />
  </>;
}

function RecordDetail({ id, close }: { id: string; close: () => void }) {
  const read = useAuditRead("/records/" + encodeURIComponent(id));
  const record = read.data;
  return <GuardedDialog title="检测结果详情" onClose={close} wide initialFocus="title"><ReadState read={read} />{record && <>
    <dl className="dialog-fields">{[["记录编号", record.id], ["检测服务", auditServiceName(record.service_code)], ["审核场景", auditSceneName(record.service_code)], ["服务编号", record.service_code], ["供应商请求编号", record.detection_request_id], ["供应商数据编号", record.data_id], ["检测时间", time(record.request_time)], ["风险等级", riskName(record.risk_level)], ["关联状态", record.account_id ? "已可靠关联" : "未关联"], ["用户", record.account_id], ["租户", record.tenant_id], ["卡片", record.card_id], ["会话", record.conversation_id], ["百炼请求编号", record.bailian_request_id]].map(([label, value]) => <div key={str(label)}><dt>{str(label)}</dt><dd className="break-all">{display(value)}</dd></div>)}</dl>
    <section className="grid gap-2"><h3 className="text-sm font-medium">检测内容与风险证据</h3><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{JSON.stringify({ labels: record.labels, content: record.content, suggestion: record.suggestion, scan_result: record.scan_result, link_evidence: record.link_evidence, raw: record.raw }, null, 2)}</pre></section>

  </>}</GuardedDialog>;
}
function AuditRecords({ kind }: { kind: "card" | "conversation" }) {
  const [routeQuery, patchQuery] = useQuery();
  const demo = useAuditDemo();
  const { token } = useAdmin();
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState("");
  const exportLock = useRef(false);
  const [scope, setScope] = useState<string>(kind === "conversation" ? "conversation_content" : kind);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [linked, setLinked] = useState("");
  const [risk, setRisk] = useState("");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [selected, setSelected] = useState("");
  const [detailMode, setDetailMode] = useState(demo);
  useEffect(() => { setSelected(""); setPage(1); setQ(""); setSearch(""); setLinked(""); setRisk(""); setScope(kind === "conversation" ? "conversation_content" : "card"); }, [demo, kind]);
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
  const unsupportedCard = kind === "card" && scope === "card" && !demo;
  async function exportRecords() {
    if (exportLock.current || unsupportedCard) return;
    exportLock.current = true; setExporting(true); setExportMessage("");
    const query = new URLSearchParams(params); query.delete("page"); query.delete("page_size");
    try { const count = await downloadAuditCsv(token, "/records/export?" + query, demo); setExportMessage(`已导出 ${count} 条记录`); }
    catch (error) { setExportMessage((error as Error).message); }
    finally { exportLock.current = false; setExporting(false); }
  }
  const columns: DataColumn<Row>[] = [
    { id: "time", header: "检测时间", defaultWidth: 170, cell: row => time(row.request_time) },
    { id: "service", header: "检测服务", defaultWidth: 150, cell: row => <div><span className="block">{auditServiceName(row.service_code)}</span><span className="text-xs text-muted-foreground">{auditSceneName(row.service_code)}</span></div> },
    { id: "owner", header: "用户 / 对象", cell: row => <div><span className="block">{display(row.account_id)}</span><span className="text-xs text-muted-foreground">{row.card_id || row.conversation_id ? display(row.card_id || row.conversation_id) : "未关联对象"}</span></div> },
    { id: "risk", header: "风险等级", defaultWidth: 100, cell: row => <Badge>{riskName(row.risk_level)}</Badge> },
    { id: "association", header: "关联状态", defaultWidth: 100, cell: row => row.account_id ? "已关联" : "未关联" },
    { id: "actions", header: "操作", defaultWidth: 96, fixed: true, cell: row => <Button variant="ghost" size="sm" onClick={() => { setDetailMode(demo); setSelected(str(row.id)); }}>查看详情</Button> },
  ];
  const prefs = useTableColumns("business", "audit-records:" + kind, columns);
  return <>
    <ListPanel label="检测记录">
    <ListToolbar embedded refresh={read.refresh} loading={read.loading} actions={<><Button size="sm" variant="outline" disabled={exporting || !read.data || unsupportedCard} onClick={exportRecords}>{exporting ? "导出中…" : "导出 CSV"}</Button><SettingsLink /></>}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setSearch(q.trim()); setPage(1); }}>
        <FilterField label="记录搜索"><Input value={q} onChange={event => setQ(event.target.value)} placeholder="请求编号或关联对象" /></FilterField><Button type="submit" variant="outline">查询</Button>
      </form>
      {kind === "card" && <FilterField label="记录范围"><SelectControl value={scope} onValueChange={value => { setScope(value); setPage(1); }}><option value="card">卡片内容</option><option value="card_context">相关对话</option></SelectControl></FilterField>}
      {kind === "conversation" && <FilterField label="记录范围"><SelectControl value={scope} onValueChange={value => { setScope(value as typeof scope); setPage(1); }}><option value="conversation">已关联对话</option><option value="conversation_content">全部对话记录</option></SelectControl></FilterField>}
      <FilterField label="关联状态"><SelectControl value={linked} onValueChange={value => { setLinked(value); setPage(1); }}><option value="">全部</option><option value="true">已关联</option><option value="false">未关联</option></SelectControl></FilterField>
      <FilterField label="风险等级"><SelectControl value={risk} onValueChange={value => { setRisk(value); setPage(1); }}><option value="">全部</option><option value="none">无风险</option><option value="low">低风险</option><option value="medium">中风险</option><option value="high">高风险</option></SelectControl></FilterField>
    </ListToolbar>
    <ReadState read={read} />{exportMessage && <p role="status" className="text-xs text-muted-foreground">{exportMessage}</p>}
      {unsupportedCard ? <div role="status" className="grid min-h-56 justify-items-center content-center gap-4 text-center"><h2 className="text-sm font-medium">卡片内容审核未接入</h2><Button size="sm" variant="outline" onClick={() => { setScope("card_context"); setPage(1); }}>查看相关对话</Button></div> : <>
      <DataTable tableLabel="检测记录" columns={prefs.visibleColumns} sizing={prefs.sizing} columnEditor={prefs.editor} rows={items} rowKey={row => str(row.id)} rowOffset={(page - 1) * size}
        loading={read.loading && !read.data ? <DeferredLoading><p className="py-6 text-sm text-muted-foreground">正在读取检测记录…</p></DeferredLoading> : undefined}
        empty={read.error ? <p className="py-6 text-sm text-muted-foreground">检测记录读取失败</p> : <p role="status" className="py-8 text-center text-sm text-muted-foreground">{search || linked || risk ? "没有符合条件的检测记录" : "暂无已同步的检测记录"}</p>} />
      <ListPagination page={page} pageSize={size} count={items.length} total={read.data ? Number(read.data.total) : undefined} loading={read.loading} hasPrevious={page > 1} hasNext={!!read.data && page * size < Number(read.data.total)} onPageChange={setPage} onPageSizeChange={value => { setSize(value); setPage(1); }} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} />      </>}

    </ListPanel>{selected && detailMode === demo && <RecordDetail key={String(demo) + selected} id={selected} close={closeDetail} />}
  </>;
}
export function UserContentAuditsPage() {
  const [query, patchQuery] = useQuery();
  const tab = query.tab === "conversation" ? "conversation" : "card";
  return <Tabs value={tab} onValueChange={value => patchQuery({ tab: value, record_id: undefined })} className="gap-4">
    <TabsList aria-label="用户内容审计类型">
      <TabsTrigger value="card">卡片审计</TabsTrigger>
      <TabsTrigger value="conversation">用户对话审计</TabsTrigger>
    </TabsList>
    <TabsContent value={tab} key={tab}><AuditRecords kind={tab} /></TabsContent>
  </Tabs>;
}
export function CardAuditsPage() { return <AuditRecords kind="card" />; }
export function ConversationAuditsPage() { return <AuditRecords kind="conversation" />; }
export function UserSafetyPage() { return <AuditUsersPage />; }

type AuditConfig = { enabled: boolean; start_at: string; interval_minutes: number };
function configOf(data: Row): AuditConfig { return { enabled: data.enabled === true, start_at: str(data.start_at), interval_minutes: Number(data.interval_minutes) }; }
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
        if (demo) await auditDemoCommand("settings", config);
        else await adminRequest(token, base + "/settings", "PATCH", { revision: data.revision, ...config });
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
    <label className="admin-form-field"><span>历史起始时间</span><span className="admin-form-control grid gap-1.5"><Input value={startText} disabled={busy || unknown} placeholder="YYYY-MM-DD HH:mm:ss" aria-describedby="audit-start-help" onChange={event => { const value = event.target.value; setStartText(value); setConfig({ ...config, start_at: value === beijingInput(initial.start_at) ? initial.start_at : parseBeijingInput(value) || value }); }} /><span id="audit-start-help" className="text-xs text-muted-foreground">北京时间，格式：YYYY-MM-DD HH:mm:ss</span></span></label>
    <label className="admin-form-field"><span>追平后检查间隔（分钟）</span><Input type="number" min={1} max={1440} value={config.interval_minutes} disabled={busy || unknown} onChange={event => setConfig({ ...config, interval_minutes: Number(event.target.value) })} /></label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{unknown && <p role="status" className="text-sm">保存结果待确认。请核实当前配置，勿重复提交。</p>}{conflict && <p role="status" className="text-sm">配置版本已变化。请关闭后刷新页面，核对最新配置再编辑。</p>}
  </GuardedDialog>;
}
export function AuditSettingsPage() {
  const demo = useAuditDemo();
  const read = useAuditRead("/settings");
  const associationRead = useAuditRead("/dashboard?dimension=all&scenario=all");
  const association = object(associationRead.data?.association);
  const associationRate = associationRead.data?.linked_count != null && Number(associationRead.data?.total) > 0 ? (Number(associationRead.data.linked_count) / Number(associationRead.data.total) * 100).toFixed(1) + "%" : "—";
  const { token, target } = useAdmin();
  const [editing, setEditing] = useState(false);
  const [action, setAction] = useState<"sync" | "connection-check">();
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [message, setMessage] = useState("");
  const [checkedAt, setCheckedAt] = useState("");
  const [, updateLocal] = useState(0);
  const refreshLocal = () => updateLocal(value => value + 1);
  useEffect(() => { setEditing(false); setAction(undefined); setMessage(""); setCheckedAt(""); }, [demo]);
  const lock = useRef(false);
  async function runLocal(command: "sync" | "connection-check") {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage("");
    try {
      await auditDemoCommand(command, undefined, refreshLocal);
      setMessage(command === "sync" ? "同步完成，本批新增 0 条记录，历史结果已追平。" : "连接验证成功");
    } catch (failure) { setMessage((failure as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  async function run() {
    if (demo || !action || lock.current) return;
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
      if (action === "connection-check") setCheckedAt(str(result.checked_at));
      setMessage(action === "sync" ? `本次处理 ${display(result.processed)} 条记录，状态：${syncNames[str(result.status)] || display(result.status)}。` : `连接验证成功 · ${time(result.checked_at)}`);
      setAction(undefined); read.refresh();
    } catch (failure) {
      if (failure instanceof ApiError && failure.uncertain) setUnknown(true);
      setMessage((failure as Error).message);
    } finally { lock.current = false; setBusy(false); }
  }
  const data = demo ? auditDemoRead("/settings") : read.data;
  const state = object(data?.state);
  const health = object(data?.health);
  const configured = data?.credential_configured === true;
  const scheduler = health.scheduler_enabled === true;
  const syncStatus = !data ? "状态待读取" : !configured ? "等待配置凭据" : state.status === "running" ? "同步中" : state.status === "failed" ? "同步失败" : !data.enabled ? "自动同步已暂停" : state.last_success_at ? "等待下次调度" : "等待首次同步";
  const canAct = configured && (demo || target.version === "v1");
  const verifiedAt = checkedAt || str(data?.checked_at);
  const taskRows: Row[] = demo ? rows(data?.tasks).map(task => ({ ...task, position: time(task.position), last_success: time(task.last_success) })) : data ? [{ id: "current-sync", name: "历史结果同步", status: syncStatus, position: state.watermark ? time(state.watermark) : "尚未开始", batch: state.next_page, last_success: time(state.last_success_at), progress: null }] : [];
  const taskColumns: DataColumn<Row>[] = [
    { id: "task", header: "同步任务", defaultWidth: 160, cell: row => str(row.name) },
    { id: "status", header: "状态", defaultWidth: 120, cell: row => <Badge>{str(row.status)}</Badge> },
    { id: "progress", header: "处理进度", cell: row => <div className="grid gap-1.5"><span className="text-xs">{row.progress == null ? `第 ${display(row.batch)} 批 · 总量未知` : String(row.progress) + "%"}</span><div className="h-1.5 overflow-hidden rounded-full bg-muted">{row.progress != null && <div className="h-full bg-primary/60" style={{ width: Number(row.progress) + "%" }} />}</div></div> },
    { id: "position", header: "已同步至", defaultWidth: 180, cell: row => str(row.position) },
    { id: "last", header: "最近成功", defaultWidth: 180, cell: row => str(row.last_success) },
  ];
  const tasks = useTableColumns("business", "audit-sync-tasks", taskColumns);
  return <>
    <ReadState read={read} />
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-3">
      <div className="grid min-w-0 gap-4 xl:col-span-2">
        <ListPanel label="连接概况">
          <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><h2 className="font-semibold">连接概况</h2><AuditScopeInfo label="接入说明"><p>仅读取已有检测结果，不重新送审卡片或对话；检出风险不代表实际拦截。</p><p>每批最多 100 条，追平后按设定间隔检查；暂停时可手动同步一批。</p><p>只读凭据由服务端管理，配置完成后单独验证连接。</p></AuditScopeInfo></div><Button size="sm" variant="outline" disabled={read.loading || associationRead.loading || busy} onClick={() => { read.refresh(); associationRead.refresh(); refreshLocal(); }}>刷新</Button></div>
          <dl className="grid gap-4 rounded-lg border bg-muted/15 p-4 sm:grid-cols-2">{[["检测服务", "阿里云 AI 安全护栏"], ["服务地域", "华东 2（上海）"], ["接入方式", "历史检测结果 · 只读查询"], ["凭据状态", !data ? "状态待读取" : configured ? "已配置" : "未配置"], ["最近验证结果", verifiedAt ? "验证成功" : "尚未验证"], ["最近验证时间", time(verifiedAt)]].map(([label, value]) => <div key={label} className="grid gap-1"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm font-medium">{label === "凭据状态" || label === "最近验证结果" ? <Badge>{value}</Badge> : value}</dd></div>)}</dl>
          {!demo && data && !configured && <div className="grid gap-3 rounded-lg border border-warning/25 bg-warning/5 p-4"><p className="text-sm font-medium">完成服务端配置后即可开始同步</p><ol className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-3">{["配置只读访问凭据", "重新启动审计服务", "验证连接并启用调度"].map((step, index) => <li key={step} className="flex items-center gap-2"><span className="grid size-5 shrink-0 place-items-center rounded-full border bg-background text-foreground">{index + 1}</span>{step}</li>)}</ol><details className="text-xs"><summary className="cursor-pointer text-primary">查看配置指引</summary><div className="mt-3 grid gap-2 leading-6 text-muted-foreground"><p>请管理员在服务端配置阿里云只读访问凭据，重启服务后点击「验证连接」。凭据不通过此页面录入。</p><p className="break-all font-mono">ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET</p><p>临时凭据还需配置 ALIBABA_CLOUD_SECURITY_TOKEN；也可使用对应的 _FILE 文件配置。仅需历史结果查询权限。</p></div></details></div>}
          <div className="flex flex-wrap items-center justify-end gap-3">{checkedAt && <span className="text-xs text-muted-foreground">{time(checkedAt)}</span>}<Button size="sm" variant="outline" disabled={!canAct || busy} onClick={() => { if (demo) void runLocal("connection-check"); else { setAction("connection-check"); setMessage(""); } }}>{busy ? "处理中…" : "验证连接"}</Button></div>
        </ListPanel>
        <ListPanel label="数据关联">
          <div className="flex items-center gap-2"><h2 className="text-sm font-semibold">数据关联</h2><AuditScopeInfo label="数据关联说明"><p>近 30 天已同步检测记录的关联质量，按检测请求去重。未关联表示缺少可靠业务归属，不代表检测失败。</p><p>卡片上下文关联不代表卡片图文已审核；缺失的计数显示为 —。</p></AuditScopeInfo></div>
          <ReadState read={associationRead} />
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">{[["关联覆盖", associationRate], ["待关联日志", display(associationRead.data?.unlinked_count)], ["对话关联", display(association.conversation_count)], ["卡片上下文", display(association.card_context_count)]].map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-medium tabular-nums">{value}</dd></div>)}</dl>
        </ListPanel>
        <ListPanel label="同步调度">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-semibold">同步调度</h2></div><Button size="sm" variant="outline" disabled={!data || busy} onClick={() => setEditing(true)}>编辑同步设置</Button></div>
          <div className="grid gap-3 sm:grid-cols-3"><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">自动同步</p><p className="mt-2 text-base font-semibold">{!data ? "—" : data.enabled ? "已启用" : "已暂停"}</p></div><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">追平后检查间隔</p><p className="mt-2 text-base font-semibold">{display(data?.interval_minutes)}<span className="ml-1 text-xs font-normal">分钟</span></p></div><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">历史起点 · 北京时间</p><p className="mt-2 break-words text-sm font-semibold">{data ? beijingInput(str(data.start_at)) : "—"}</p></div></div>
          <div className="border-t pt-3 text-xs text-muted-foreground">下次调度：{data?.enabled && configured && scheduler && health.next_run_at ? time(health.next_run_at) : "—"}</div>
        </ListPanel>
      </div>
      <ListPanel label="运行健康"><div className="flex items-center justify-between gap-2"><h2 className="font-semibold">运行健康</h2><Badge>{syncStatus}</Badge></div>
        <SecurityAuditSyncHealth items={rows(data?.sync_trend)} />
        <dl className="grid gap-4">{[["最近成功同步", time(state.last_success_at)], ["历史同步至", time(state.watermark)], ["当前追赶区间", state.window_start && state.window_end ? time(state.window_start) + " — " + time(state.window_end) : state.last_success_at && !state.last_error && state.status === "idle" && health.status === "scheduled" ? "已追平" : "尚未开始"], ["当前读取批次", state.window_start ? "第 " + display(state.next_page) + " 页" : "—"]].map(([label, value]) => <div key={label} className="border-b pb-3 last:border-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-2 break-words text-sm font-medium">{value}</dd></div>)}</dl>
        {state.last_error && <div role="status" className="rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-xs leading-6 text-destructive">{syncErrors[str(state.last_error)] || "同步未完成，请稍后刷新或检查接入配置。"}</div>}
      </ListPanel>
    </div>
    <ListPanel label="同步任务"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-semibold">同步任务</h2><Button size="sm" disabled={!canAct || busy || state.status === "running"} onClick={() => { if (demo) void runLocal("sync"); else { setAction("sync"); setMessage(""); } }}>同步一批历史结果</Button></div><DataTable tableLabel="同步任务" columns={tasks.visibleColumns} sizing={tasks.sizing} columnEditor={tasks.editor} rows={taskRows} rowKey={row => str(row.id)} rowOffset={undefined} showRowNumber={false} empty={<p className="py-6 text-sm text-muted-foreground">尚无同步任务</p>} /></ListPanel>
    <ListPanel label="审计能力"><div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">审计能力</h2><span className="text-xs text-muted-foreground">近 30 天已同步结果</span></div><div className="grid gap-3 sm:grid-cols-3">{[{ id: "input", name: "用户输入", scope: "对话请求中的用户输入" }, { id: "output", name: "模型输出", scope: "模型生成的回复内容" }, { id: "card", name: "卡片内容", scope: "卡片自身内容，不含对话上下文" }].map(capability => {
      const available = capability.id !== "card" || demo;
      const stage = rows(associationRead.data?.stages).find(item => item.id === capability.id);
      return <div key={capability.id} className="grid gap-3 rounded-lg border p-4"><div className="flex items-center justify-between gap-2"><span className="text-sm font-medium">{capability.name}</span><Badge>{!available ? "未接入" : configured ? "历史结果" : "待接入"}</Badge></div><p className="text-xs text-muted-foreground">{capability.scope}</p><dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="text-xs text-muted-foreground">检测记录</dt><dd className="mt-1 font-semibold tabular-nums">{available ? display(stage?.total) : "—"}</dd></div><div><dt className="text-xs text-muted-foreground">检出风险</dt><dd className="mt-1 font-semibold tabular-nums">{available ? display(stage?.risk_count) : "—"}</dd></div></dl><p className="border-t pt-3 text-xs text-muted-foreground">{available ? "阿里云 AI 安全护栏 · 只读归集" : "卡片上下文关联不计为内容审核"}</p></div>;
    })}</div></ListPanel>
    {message && !action && <p role="status" className="rounded-lg border bg-muted/20 px-4 py-3 text-sm">{message}</p>}

    {editing && data && <SettingsDialog demo={demo} data={data} close={() => setEditing(false)} saved={() => { setEditing(false); setMessage("同步设置已保存"); read.refresh(); refreshLocal(); }} />}
    {action && !demo && <GuardedDialog title={action === "sync" ? "同步历史检测结果" : "验证阿里云连接"} busy={busy || unknown} onClose={() => setAction(undefined)} footer={<Button disabled={busy} onClick={run}>{busy ? "处理中…" : unknown ? "核实同步状态" : "确认执行"}</Button>}><p className="text-sm leading-6">{unknown ? "请求结果待确认。请先核实服务端同步状态；系统不会自动重试。" : action === "sync" ? "从服务端保存的同步位置读取一批历史结果，不改变供应商规则，也不触发内容检测。" : "通过只读查询验证服务端凭据与访问权限，不发起内容检测。"}</p>{message && <p role="alert" className="text-sm text-destructive">{message}</p>}</GuardedDialog>}
  </>;
}
