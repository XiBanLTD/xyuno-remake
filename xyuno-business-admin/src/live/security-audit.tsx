import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { DeferredLoading, FilterField, ListPanel, SelectControl } from "@xinyuzhou/admin-ui";
import { Badge } from "@/components/shared/ui";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ApiError, adminRequest, object, rows, str, type Row } from "./infra/api";
import { useResourceRead as useBillingRead } from "./infra/resource";
import { useAdmin } from "./auth/session";
import { ListToolbar } from "./shared/lists/list-toolbar";
import { ListPagination } from "./shared/lists/list-pagination";
import { AuditOverview, type AuditDimension, type AuditScenario } from "./security-audit-dashboard";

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
const riskName = (value: unknown) => riskNames[str(value)] || display(value);
function SettingsLink() {
  return <Button variant="outline" size="sm" asChild><Link to="/$module" params={{ module: "audit-settings" }} search={{}}>查看接入设置</Link></Button>;
}
function useAuditRead(path: string) {
  const { target } = useAdmin();
  const read = useBillingRead(target.version === "v1" ? base + path : "");
  return { ...read, error: target.version !== "v1" ? "此功能仅在 v1 管理环境提供。" : read.error };
}
function ReadState({ read }: { read: ReturnType<typeof useAuditRead> }) {
  return <>{read.error && <p role="alert" className="text-sm text-destructive">{read.error}</p>}
    {read.loading && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取审计数据…</p></DeferredLoading>}</>;
}
export function AuditDashboardPage() {
  const [dimension, setDimension] = useState<AuditDimension>("all");
  const [scenario, setScenario] = useState<AuditScenario>("all");
  const read = useAuditRead("/dashboard?dimension=" + encodeURIComponent(dimension) + "&scenario=" + encodeURIComponent(scenario));
  return <>
    <ListToolbar refresh={read.refresh} loading={read.loading} actions={<SettingsLink />}><span className="text-sm font-medium">最近 30 天</span><span className="text-xs text-muted-foreground">北京时间 · 已同步检测结果</span></ListToolbar>
    <ReadState read={read} /><AuditOverview data={read.data} dimension={dimension} onDimensionChange={setDimension} scenario={scenario} onScenarioChange={setScenario} loading={read.loading} />
  </>;
}

function RecordDetail({ id, close }: { id: string; close: () => void }) {
  const read = useAuditRead("/records/" + encodeURIComponent(id));
  const record = read.data;
  return <GuardedDialog title="检测结果详情" onClose={close} wide initialFocus="title"><ReadState read={read} />{record && <>
    <dl className="dialog-fields">{[["记录编号", record.id], ["检测服务", record.service_code], ["供应商请求编号", record.detection_request_id], ["供应商数据编号", record.data_id], ["检测时间", time(record.request_time)], ["风险等级", riskName(record.risk_level)], ["关联状态", record.account_id ? "已可靠关联" : "未关联"], ["用户", record.account_id], ["租户", record.tenant_id], ["卡片", record.card_id], ["会话", record.conversation_id], ["百炼请求编号", record.bailian_request_id]].map(([label, value]) => <div key={str(label)}><dt>{str(label)}</dt><dd className="break-all">{display(value)}</dd></div>)}</dl>
    <section className="grid gap-2"><h3 className="text-sm font-medium">检测内容与风险证据</h3><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{JSON.stringify({ labels: record.labels, content: record.content, suggestion: record.suggestion, scan_result: record.scan_result, link_evidence: record.link_evidence, raw: record.raw }, null, 2)}</pre></section>
    <p className="text-xs text-muted-foreground">记录只反映供应商检测结果。未可靠关联的记录不能用于判断某个用户的风险。</p>
  </>}</GuardedDialog>;
}
function AuditRecords({ kind }: { kind: "card" | "conversation" }) {
  const [scope, setScope] = useState<string>(kind === "conversation" ? "all" : kind);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [linked, setLinked] = useState("");
  const [risk, setRisk] = useState("");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [selected, setSelected] = useState("");
  const params = new URLSearchParams({ kind: scope, page: String(page), page_size: String(size) });
  if (search) params.set("q", search);
  if (linked) params.set("linked", linked);
  if (risk) params.set("risk_level", risk);
  const read = useAuditRead("/records?" + params);
  const items = rows(read.data?.items);
  return <>
    <ListToolbar refresh={read.refresh} loading={read.loading} actions={<SettingsLink />}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setSearch(q.trim()); setPage(1); }}>
        <FilterField label="记录搜索"><Input value={q} onChange={event => setQ(event.target.value)} placeholder="请求编号或关联对象" /></FilterField><Button type="submit" variant="outline">查询</Button>
      </form>
      {kind === "card" && <FilterField label="记录范围"><SelectControl value={scope} onValueChange={value => { setScope(value); setPage(1); }}><option value="card">卡片内容审核</option><option value="card_context">卡片会话上下文检测</option></SelectControl></FilterField>}
      {kind === "conversation" && <FilterField label="记录范围"><SelectControl value={scope} onValueChange={value => { setScope(value as typeof scope); setPage(1); }}><option value="conversation">已识别的对话</option><option value="all">全部检测结果（含未关联）</option></SelectControl></FilterField>}
      <FilterField label="关联状态"><SelectControl value={linked} onValueChange={value => { setLinked(value); setPage(1); }}><option value="">全部</option><option value="true">已关联</option><option value="false">未关联</option></SelectControl></FilterField>
      <FilterField label="风险等级"><SelectControl value={risk} onValueChange={value => { setRisk(value); setPage(1); }}><option value="">全部</option><option value="none">无风险</option><option value="low">低风险</option><option value="medium">中风险</option><option value="high">高风险</option></SelectControl></FilterField>
    </ListToolbar>
    <ListPanel label="检测记录"><ReadState read={read} />{kind === "card" && scope === "card" && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 p-4"><div><h2 className="text-sm font-medium">卡片内容审核尚未接入</h2><p className="mt-1 text-xs text-muted-foreground">当前可查询的是关联到卡片的会话请求检测，不能用来证明卡片图文已通过审核。</p></div><Button size="sm" variant="outline" onClick={() => { setScope("card_context"); setPage(1); }}>查看卡片上下文检测</Button></div>}<p className="text-xs leading-5 text-muted-foreground">{kind === "card" ? scope === "card_context" ? "仅展示检测请求可可靠关联的卡片上下文，不代表卡片图文已完成审核。" : "卡片内容审核结果尚未接入；可切换范围查看关联的会话请求检测。" : "默认展示全部检测结果（含未关联），可切换为已识别的对话。"} 检出风险不等同于已拦截。</p>
      <div className="overflow-x-auto rounded-lg border"><Table aria-label="检测记录"><TableHeader className="bg-muted/65"><TableRow>{["检测时间", "检测服务", "用户 / 对象", "风险等级", "关联状态", "操作"].map(label => <TableHead key={label} className="whitespace-nowrap">{label}</TableHead>)}</TableRow></TableHeader><TableBody>
        {items.map(item => <TableRow key={str(item.id)}><TableCell className="whitespace-nowrap">{time(item.request_time)}</TableCell><TableCell>{display(item.service_code)}</TableCell><TableCell className="max-w-56 break-all">{display(item.account_id)}<span className="block text-xs text-muted-foreground">{display(item.card_id || item.conversation_id || item.data_id)}</span></TableCell><TableCell><Badge>{riskName(item.risk_level)}</Badge></TableCell><TableCell>{item.account_id ? "已可靠关联" : "未关联"}</TableCell><TableCell><Button variant="ghost" size="sm" onClick={() => setSelected(str(item.id))}>查看详情</Button></TableCell></TableRow>)}
        {read.data && !items.length && <TableRow><TableCell colSpan={6}><p role="status" className="py-16 text-center text-muted-foreground">{kind === "card" && scope === "card" ? "当前尚不提供卡片内容审核结果" : search || linked || risk ? "没有符合条件的检测记录" : "暂无已同步的检测记录"}</p></TableCell></TableRow>}
      </TableBody></Table></div>
      <ListPagination page={page} pageSize={size} count={items.length} total={read.data ? Number(read.data.total) : undefined} loading={read.loading} hasPrevious={page > 1} hasNext={!!read.data && page * size < Number(read.data.total)} onPageChange={setPage} onPageSizeChange={value => { setSize(value); setPage(1); }} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} />
    </ListPanel>{selected && <RecordDetail id={selected} close={() => setSelected("")} />}
  </>;
}
export function CardAuditsPage() { return <AuditRecords kind="card" />; }
export function ConversationAuditsPage() { return <AuditRecords kind="conversation" />; }
export function UserSafetyPage() {
  const read = useAuditRead("/users");
  return <><ListToolbar refresh={read.refresh} loading={read.loading} actions={<SettingsLink />} /><ListPanel label="用户安全分析"><ReadState read={read} /><p className="text-sm leading-6 text-muted-foreground">仅展示前 100 个已可靠关联的账号汇总，按租户与账号分开统计。风险次数不代表已拦截或已确认违规；未关联记录不计入用户分析。</p>
    <div className="overflow-x-auto rounded-lg border"><Table><TableHeader className="bg-muted/65"><TableRow>{["账号", "租户", "关联检测记录", "检出风险"].map(label => <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader><TableBody>{rows(read.data?.items).map(item => <TableRow key={str(item.tenant_id) + ":" + str(item.account_id)}><TableCell className="break-all">{display(item.account_id)}</TableCell><TableCell className="break-all">{display(item.tenant_id)}</TableCell><TableCell>{display(item.record_count)}</TableCell><TableCell>{display(item.risk_count)}</TableCell></TableRow>)}{read.data && !rows(read.data.items).length && <TableRow><TableCell colSpan={4}><p role="status" className="py-16 text-center text-muted-foreground">暂无可可靠关联的用户检测记录</p></TableCell></TableRow>}</TableBody></Table></div>
  </ListPanel></>;
}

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
function SettingsDialog({ data, close, saved }: { data: Row; close: () => void; saved: () => void }) {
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
    <label className="admin-form-field"><span>历史起始时间</span><span className="admin-form-control grid gap-1.5"><Input value={startText} disabled={busy || unknown} placeholder="YYYY-MM-DD HH:mm:ss" aria-describedby="audit-start-help" onChange={event => { const value = event.target.value; setStartText(value); setConfig({ ...config, start_at: value === beijingInput(initial.start_at) ? initial.start_at : parseBeijingInput(value) || value }); }} /><span id="audit-start-help" className="text-xs text-muted-foreground">北京时间，格式：YYYY-MM-DD HH:mm:ss</span></span></label>
    <label className="admin-form-field"><span>追平后检查间隔（分钟）</span><Input type="number" min={1} max={1440} value={config.interval_minutes} disabled={busy || unknown} onChange={event => setConfig({ ...config, interval_minutes: Number(event.target.value) })} /></label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{unknown && <p role="status" className="text-sm">保存结果待确认。请核实当前配置，勿重复提交。</p>}{conflict && <p role="status" className="text-sm">配置版本已变化。请关闭后刷新页面，核对最新配置再编辑。</p>}
  </GuardedDialog>;
}
export function AuditSettingsPage() {
  const read = useAuditRead("/settings");
  const { token, target } = useAdmin();
  const [editing, setEditing] = useState(false);
  const [action, setAction] = useState<"sync" | "connection-check">();
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [message, setMessage] = useState("");
  const [checkedAt, setCheckedAt] = useState("");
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
      if (action === "connection-check") setCheckedAt(str(result.checked_at));
      setMessage(action === "sync" ? `本次处理 ${display(result.processed)} 条记录，状态：${syncNames[str(result.status)] || display(result.status)}。` : `连接验证成功 · ${time(result.checked_at)}`);
      setAction(undefined); read.refresh();
    } catch (failure) {
      if (failure instanceof ApiError && failure.uncertain) setUnknown(true);
      setMessage((failure as Error).message);
    } finally { lock.current = false; setBusy(false); }
  }
  const data = read.data;
  const state = object(data?.state);
  const health = object(data?.health);
  const configured = data?.credential_configured === true;
  const scheduler = health.scheduler_enabled === true;
  const syncStatus = !data ? "状态待读取" : !configured ? "等待配置凭据" : state.status === "running" ? "同步中" : state.status === "failed" ? "同步失败" : !data.enabled ? "自动同步已暂停" : state.last_success_at ? "等待下次调度" : "等待首次同步";
  const canAct = configured && target.version === "v1";
  return <>
    <ListToolbar refresh={read.refresh} loading={read.loading}><span className="text-sm font-medium">阿里云 AI 安全护栏</span><Badge>只读结果同步</Badge></ListToolbar><ReadState read={read} />
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-3">
      <div className="grid min-w-0 gap-4 xl:col-span-2">
        <ListPanel label="连接概况">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-semibold">连接概况</h2><p className="mt-1 text-xs text-muted-foreground">同步云端已完成的检测结果，用于本地追溯与分析</p></div><Badge>{!data ? "状态待读取" : checkedAt ? "本次连接已验证" : configured ? "凭据已配置 · 待验证" : "尚未配置凭据"}</Badge></div>
          <div className="grid gap-4 rounded-lg border bg-muted/15 p-4 sm:grid-cols-2"><div className="grid gap-1"><span className="text-xs text-muted-foreground">检测服务</span><span className="text-sm font-medium">阿里云 AI 安全护栏</span></div><div className="grid gap-1"><span className="text-xs text-muted-foreground">服务地域</span><span className="text-sm font-medium">华东 2（上海）</span></div><div className="grid gap-1"><span className="text-xs text-muted-foreground">服务端凭据</span><span className="text-sm font-medium">{!data ? "—" : configured ? "已配置，不在页面显示密钥" : "未配置，暂无法读取检测日志"}</span></div><div className="grid gap-1"><span className="text-xs text-muted-foreground">本次连接验证</span><span className="text-sm font-medium">{checkedAt ? time(checkedAt) : "尚未验证"}</span></div></div>
          {data && !configured && <div className="grid gap-3 rounded-lg border border-warning/25 bg-warning/5 p-4"><p className="text-sm font-medium">完成服务端配置后即可开始同步</p><ol className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-3">{["配置只读访问凭据", "重新启动审计服务", "验证连接并启用调度"].map((step, index) => <li key={step} className="flex items-center gap-2"><span className="grid size-5 shrink-0 place-items-center rounded-full border bg-background text-foreground">{index + 1}</span>{step}</li>)}</ol><details className="text-xs"><summary className="cursor-pointer text-primary">查看配置指引</summary><div className="mt-3 grid gap-2 leading-6 text-muted-foreground"><p>请管理员在服务端配置阿里云只读访问凭据，重启服务后点击「验证连接」。凭据不通过此页面录入。</p><p className="break-all font-mono">ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET</p><p>临时凭据还需配置 ALIBABA_CLOUD_SECURITY_TOKEN；也可使用对应的 _FILE 文件配置。仅需历史结果查询权限。</p></div></details></div>}
          <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">凭据已配置不代表连接验证成功</p><Button size="sm" variant="outline" disabled={!canAct} onClick={() => { setAction("connection-check"); setMessage(""); }}>验证连接</Button></div>
        </ListPanel>
        <ListPanel label="同步调度">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-semibold">同步调度</h2><p className="mt-1 text-xs text-muted-foreground">后台自动追赶历史记录，页面关闭后仍由服务端执行</p></div><Button size="sm" variant="outline" disabled={!data} onClick={() => setEditing(true)}>编辑同步设置</Button></div>
          <div className="grid gap-3 sm:grid-cols-3"><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">自动同步</p><p className="mt-2 text-base font-semibold">{!data ? "—" : data.enabled ? "已启用" : "已暂停"}</p><p className="mt-1 text-xs text-muted-foreground">{!data ? "读取调度状态中" : !configured ? "等待凭据配置" : scheduler ? "后台调度运行中" : "等待后台调度状态"}</p></div><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">追平后检查间隔</p><p className="mt-2 text-base font-semibold">{display(data?.interval_minutes)}<span className="ml-1 text-xs font-normal">分钟</span></p><p className="mt-1 text-xs text-muted-foreground">追平后按此间隔检查新结果</p></div><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">历史起点 · 北京时间</p><p className="mt-2 break-words text-sm font-semibold">{data ? beijingInput(str(data.start_at)) : "—"}</p><p className="mt-1 text-xs text-muted-foreground">首次同步或调整起点时使用</p></div></div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground"><span>{!data ? "同步设置待读取。" : data.enabled ? "开启自动同步后逐页追赶历史，每次最多 100 条；追平后按设定间隔检查新结果。" : "自动同步已暂停；手动操作仅读取一批，完成后不会自动继续。"}</span><span>下次调度：{data?.enabled && configured && scheduler && health.next_run_at ? time(health.next_run_at) : "—"}</span></div>
        </ListPanel>
      </div>
      <ListPanel label="运行健康"><div className="flex items-center justify-between gap-2"><h2 className="font-semibold">运行健康</h2><Badge>{syncStatus}</Badge></div>
        <dl className="grid gap-4">{[["最近成功同步", time(state.last_success_at)], ["历史同步至", time(state.watermark)], ["当前追赶区间", state.window_start && state.window_end ? time(state.window_start) + " — " + time(state.window_end) : "尚未开始"], ["当前读取批次", state.window_start ? "第 " + display(state.next_page) + " 页" : "—"]].map(([label, value]) => <div key={label} className="border-b pb-3 last:border-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-2 break-words text-sm font-medium">{value}</dd></div>)}</dl>
        {state.last_error ? <div role="status" className="rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-xs leading-6 text-destructive">{syncErrors[str(state.last_error)] || "同步未完成，请稍后刷新或检查接入配置。"}</div> : <p className="text-xs text-muted-foreground">{!data ? "尚未读取运行状态。" : state.last_success_at ? "最近一次同步未记录异常。" : "尚无同步运行记录，不代表内容已通过检测。"}</p>}
        <Button disabled={!canAct || state.status === "running"} onClick={() => { setAction("sync"); setMessage(""); }}>同步一批历史结果</Button><p className="text-xs leading-5 text-muted-foreground">每次最多读取 100 条。自动同步关闭时，手动完成后不会继续读取下一批。</p>
      </ListPanel>
    </div>
    {message && !action && <p role="status" className="rounded-lg border bg-muted/20 px-4 py-3 text-sm">{message}</p>}
    <div className="grid gap-3 rounded-xl border bg-card px-4 py-3 text-xs leading-6 text-muted-foreground sm:grid-cols-2"><p><strong className="font-medium text-foreground">数据同步范围　</strong>读取供应商已有检测日志；当前不支持扫描全部用户卡片或重新送审历史对话。</p><p><strong className="font-medium text-foreground">关联与防护　</strong>卡片关联仅指请求上下文；检出风险与处置建议不代表本地已实际拦截。</p></div>
    {editing && data && <SettingsDialog data={data} close={() => setEditing(false)} saved={() => { setEditing(false); read.refresh(); }} />}
    {action && <GuardedDialog title={action === "sync" ? "同步历史检测结果" : "验证阿里云连接"} busy={busy || unknown} onClose={() => setAction(undefined)} footer={<Button disabled={busy} onClick={run}>{busy ? "处理中…" : unknown ? "核实同步状态" : "确认执行"}</Button>}><p className="text-sm leading-6">{unknown ? "请求结果待确认。请先核实服务端同步状态；系统不会自动重试。" : action === "sync" ? "从服务端保存的同步位置读取一批历史结果，不改变供应商规则，也不触发内容检测。" : "通过只读查询验证服务端凭据与访问权限，不发起内容检测。"}</p>{message && <p role="alert" className="text-sm text-destructive">{message}</p>}</GuardedDialog>}
  </>;
}
