import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { DeferredLoading, FilterField, ListPanel, SelectControl } from "@xinyuzhou/admin-ui";
import { Badge } from "@/components/shared/ui";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ApiError, adminRequest, object, rows, str, type Row } from "./api";
import { useBillingRead } from "./billing-display";
import { useAdmin } from "./session";
import { ListToolbar } from "./list-toolbar";
import { ListPagination } from "./list-pagination";

const base = "product/security-audit";
const display = (value: unknown) => value == null || value === "" ? "—" : str(value);
const time = (value: unknown) => value ? new Date(str(value)).toLocaleString("zh-CN") : "尚无记录";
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
function SyncState({ state }: { state: Row }) {
  return <dl className="grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-4">
    {[["同步状态", syncNames[str(state.status)] || "尚无记录"], ["最近成功同步", time(state.last_success_at)], ["已同步至", time(state.watermark)], ["当前分页", display(state.next_page)]].map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}
    {state.last_error && <div className="sm:col-span-2 xl:col-span-4"><dt className="text-destructive">最近同步错误</dt><dd className="mt-1 break-words">{syncErrors[str(state.last_error)] || "同步未完成，请稍后刷新或检查接入配置。"}</dd></div>}
  </dl>;
}
function Metrics({ items }: { items: [string, unknown][] }) {
  return <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{items.map(([label, value]) => <ListPanel key={label} label={label}><h2 className="text-sm text-muted-foreground">{label}</h2><p className="text-2xl font-semibold tabular-nums">{display(value)}</p></ListPanel>)}</div>;
}
export function AuditDashboardPage() {
  const read = useAuditRead("/dashboard");
  const data = read.data;
  return <>
    <ListToolbar refresh={read.refresh} loading={read.loading} actions={<SettingsLink />} />
    <ReadState read={read} />
    <Metrics items={[["已同步检测记录", data?.total], ["检出风险", data?.risk_count], ["已可靠关联", data?.linked_count], ["未关联记录", data?.unlinked_count]]} />
    <ListPanel label="统计范围"><h2 className="font-semibold">统计范围</h2><p className="text-sm leading-6 text-muted-foreground">仅统计本地已同步的阿里云检测结果，不代表全部业务调用或全部历史请求。检出风险不等同于已拦截、人工处置或用户违规；未关联结果不会推测用户身份。当前未建立人工待处理队列。</p><SyncState state={object(data?.state)} /></ListPanel>
    <div className="grid gap-4 lg:grid-cols-2">{[["检测服务分布", "by_service"], ["风险等级分布", "by_risk"]].map(([title, key]) => <ListPanel key={key} label={title}><h2 className="font-semibold">{title}</h2>{data && rows(data[key]).length ? <ul className="divide-y">{rows(data[key]).map(item => <li key={str(item.name)} className="flex justify-between gap-3 py-2 text-sm"><span>{display(item.name)}</span><span className="tabular-nums">{display(item.count)}</span></li>)}</ul> : <p className="py-8 text-center text-sm text-muted-foreground">暂无可展示的分布数据</p>}</ListPanel>)}</div>
    <ListPanel label="请求与风险趋势"><h2 className="font-semibold">请求与风险趋势</h2><p className="py-8 text-center text-sm text-muted-foreground">趋势统计尚未开放；当前可查看已同步记录及风险分布。覆盖率、服务容量与 QPS 数据尚未接入。</p></ListPanel>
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
      {kind === "conversation" && <FilterField label="记录范围"><SelectControl value={scope} onValueChange={value => { setScope(value as typeof scope); setPage(1); }}><option value="conversation">已识别的对话</option><option value="all">全部检测结果（含未关联）</option></SelectControl></FilterField>}
      <FilterField label="关联状态"><SelectControl value={linked} onValueChange={value => { setLinked(value); setPage(1); }}><option value="">全部</option><option value="true">已关联</option><option value="false">未关联</option></SelectControl></FilterField>
      <FilterField label="风险等级"><SelectControl value={risk} onValueChange={value => { setRisk(value); setPage(1); }}><option value="">全部</option><option value="none">无风险</option><option value="low">低风险</option><option value="medium">中风险</option><option value="high">高风险</option></SelectControl></FilterField>
    </ListToolbar>
    <ListPanel label="检测记录"><ReadState read={read} /><p className="text-xs leading-5 text-muted-foreground">{kind === "card" ? "仅展示能够可靠关联到卡片的结果。" : "默认展示全部检测结果（含未关联），可切换为已识别的对话。"} 检出风险不等同于已拦截。</p>
      <div className="overflow-x-auto rounded-lg border"><Table aria-label="检测记录"><TableHeader className="bg-muted/65"><TableRow>{["检测时间", "检测服务", "用户 / 对象", "风险等级", "关联状态", "操作"].map(label => <TableHead key={label} className="whitespace-nowrap">{label}</TableHead>)}</TableRow></TableHeader><TableBody>
        {items.map(item => <TableRow key={str(item.id)}><TableCell className="whitespace-nowrap">{time(item.request_time)}</TableCell><TableCell>{display(item.service_code)}</TableCell><TableCell className="max-w-56 break-all">{display(item.account_id)}<span className="block text-xs text-muted-foreground">{display(item.card_id || item.conversation_id || item.data_id)}</span></TableCell><TableCell><Badge>{riskName(item.risk_level)}</Badge></TableCell><TableCell>{item.account_id ? "已可靠关联" : "未关联"}</TableCell><TableCell><Button variant="ghost" size="sm" onClick={() => setSelected(str(item.id))}>查看详情</Button></TableCell></TableRow>)}
        {read.data && !items.length && <TableRow><TableCell colSpan={6}><p role="status" className="py-16 text-center text-muted-foreground">{search || linked || risk ? "没有符合条件的检测记录" : "暂无已同步的检测记录"}</p></TableCell></TableRow>}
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
    <label className="admin-form-field"><span>同步间隔（分钟）</span><Input type="number" min={1} max={1440} value={config.interval_minutes} disabled={busy || unknown} onChange={event => setConfig({ ...config, interval_minutes: Number(event.target.value) })} /></label>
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
      setMessage(action === "sync" ? `本次处理 ${display(result.processed)} 条记录，状态：${syncNames[str(result.status)] || display(result.status)}。` : `连接验证成功 · ${time(result.checked_at)}`);
      setAction(undefined); read.refresh();
    } catch (failure) {
      if (failure instanceof ApiError && failure.uncertain) setUnknown(true);
      setMessage((failure as Error).message);
    } finally { lock.current = false; setBusy(false); }
  }
  const data = read.data;
  return <>
    <ListToolbar refresh={read.refresh} loading={read.loading} actions={data && <Button variant="outline" onClick={() => setEditing(true)}>编辑同步设置</Button>} /><ReadState read={read} />
    <ListPanel label="阿里云内容安全"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">阿里云内容安全</h2><Badge>{data?.credential_configured ? "服务端凭据已配置" : "等待服务端配置凭据"}</Badge></div>
      <p className="text-sm leading-6 text-muted-foreground">读取 MultiModalGuard 的历史检测结果并保存到本地，不发起新的内容检测。凭据由服务端环境管理，页面不读取或保存密钥。</p>
      {data && <><dl className="dialog-fields">{[["自动同步", data.enabled ? "已启用" : "已暂停"], ["历史起始时间", time(data.start_at)], ["同步间隔", `${display(data.interval_minutes)} 分钟`], ["地域", data.region], ["资源类型", data.resource_type]].map(([label, value]) => <div key={str(label)}><dt>{str(label)}</dt><dd>{display(value)}</dd></div>)}</dl><SyncState state={object(data.state)} /></>}
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={!data?.credential_configured || target.version !== "v1"} onClick={() => { setAction("connection-check"); setMessage(""); }}>验证连接</Button><Button disabled={!data?.credential_configured || object(data?.state).status === "running" || target.version !== "v1"} onClick={() => { setAction("sync"); setMessage(""); }}>同步一批历史结果</Button></div>
      {message && !action && <p role="status" className="text-sm">{message}</p>}
    </ListPanel>
    <ListPanel label="数据边界"><h2 className="font-semibold">数据边界</h2><p className="text-sm leading-6 text-muted-foreground">历史结果通过供应商请求编号与本地检测调用记录可靠关联。旧记录缺少编号、归属冲突或本地业务对象不存在时，保留未关联状态。卡片、对话和用户分析仅展示可以证实的关联。同步失败不表示已同步范围没有风险。</p></ListPanel>
    {editing && data && <SettingsDialog data={data} close={() => setEditing(false)} saved={() => { setEditing(false); read.refresh(); }} />}
    {action && <GuardedDialog title={action === "sync" ? "同步历史检测结果" : "验证阿里云连接"} busy={busy || unknown} onClose={() => setAction(undefined)} footer={<Button disabled={busy} onClick={run}>{busy ? "处理中…" : unknown ? "核实同步状态" : "确认执行"}</Button>}><p className="text-sm leading-6">{unknown ? "请求结果待确认。请先核实服务端同步状态；系统不会自动重试。" : action === "sync" ? "从服务端保存的同步位置读取一批历史结果，不改变供应商规则，也不触发内容检测。" : "通过只读查询验证服务端凭据与访问权限，不发起内容检测。"}</p>{message && <p role="alert" className="text-sm text-destructive">{message}</p>}</GuardedDialog>}
  </>;
}
