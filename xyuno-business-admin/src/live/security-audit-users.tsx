import { useEffect, useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { Link } from "@tanstack/react-router";
import { DataTable, DeferredLoading, FilterField, ListPanel, SelectControl, type DataColumn } from "@xinyuzhou/admin-ui";
import { RightDrawer } from "@/components/shared/right-drawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
function MetricMiniTrend({items,field,label,color}:{items:Row[];field:string;label:string;color:string}){
 return <div aria-label={label+'近30天趋势'} className="relative h-12 min-w-0 w-full [&_.recharts-surface:focus:not(:focus-visible)]:outline-none [&_.recharts-surface:focus-visible]:outline-2 [&_.recharts-surface:focus-visible]:outline-offset-2 [&_.recharts-surface:focus-visible]:outline-ring">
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
 return <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-xs"><span className="text-muted-foreground">近7日{users?'参与':'新增'} {count(value.current)}</span><span className="font-medium tabular-nums" title={`截至昨日的7个完整北京自然日，对比前7日；前7日 ${count(value.previous)}，差值 ${count(value.delta)}`}>{change}</span></div>;
}
function useSafetyRead(path: string) { return useAuditData(path); }

function State({ read }: { read: ReturnType<typeof useSafetyRead> }) {
  return <>{read.error && <p role="alert" className="text-sm text-destructive">{read.error}</p>}{read.loading && !read.data && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取…</p></DeferredLoading>}</>;
}
function SafetyTrend({ trend, available, ready = true, renderHeader }: { trend: Row[]; available: boolean; ready?: boolean; renderHeader?: (legend: ReactNode) => ReactNode }) {
  if (!ready || !available) return <>{renderHeader?.(null)}<div className="grid min-h-52 place-items-center rounded-lg bg-muted/15"><p className="text-sm text-muted-foreground">{ready ? "暂无已关联用户数据" : "行为数据待读取"}</p></div></>;
  return <DashboardTrend items={trend.map(item => ({ ...item, day: item.date }))} fields={["total", "risk_count"]} periodField="day" seriesLabels={{ total: "检测请求", risk_count: "检出风险" }} units="次" detail={false} renderHeader={renderHeader} />;
}
function BehaviorDistribution({ stages, available }: { stages: Row[]; available: boolean }) {
  const ordered = [...(stages.some(stage => stage.id === "card") ? [{ id: "card", label: "卡片内容" }] : []), { id: "input", label: "用户输入" }, { id: "output", label: "模型输出" }, { id: "unknown", label: "未分类" }];
  const total = stages.reduce((sum, item) => sum + Number(item.total), 0);
  return <div className="grid gap-4">{ordered.map((item, index) => {
    const stage = stages.find(stage => stage.id === item.id);
    const width = available && total ? Number(stage?.total ?? 0) / total * 100 : 0;
    return <div key={item.id} className="grid gap-2"><div className="flex justify-between gap-3 text-xs"><span>{item.label}</span><span className="flex items-center gap-3 tabular-nums"><span>{available ? count(stage?.total) : "—"}<span className="ml-1 text-muted-foreground">次</span></span><span className="min-w-12 text-right text-muted-foreground">{available && stage ? rate(width / 100) : "—"}</span></span></div><div className="h-2 overflow-hidden rounded-full bg-muted">{available && <div className="h-full rounded-full" style={{ width: width + "%", background: seriesColor(index) }} />}</div></div>;
  })}</div>;
}
function UserBehaviorDetail({ account, close }: { account: Row; close: () => void }) {
  const params = new URLSearchParams({ tenant_id: str(account.tenant_id) });
  const read = useSafetyRead("/users/" + encodeURIComponent(str(account.account_id)) + "?" + params);
  const user = object(read.data?.user);
  const recordGroups = new Map<string, Row[]>();
  for (const record of rows(read.data?.recent_records)) {
    const day = record.request_time ? new Date(str(record.request_time)).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric" }) : "日期未提供";
    recordGroups.set(day, [...(recordGroups.get(day) ?? []), record]);
  }
  const riskLabels = rows(read.data?.top_labels).slice().sort((a, b) => Number(b.count) - Number(a.count));
  const maxLabelCount = Math.max(1, ...riskLabels.map(item => Number(item.count)));
  const riskStates: Record<string, { label: string; color: string }> = {
    high: { label: "高风险", color: "border-destructive/25 bg-destructive/10 text-destructive" },
    medium: { label: "中风险", color: "border-warning/25 bg-warning/10 text-warning" },
    low: { label: "低风险", color: "border-warning/25 bg-warning/10 text-warning" },
    none: { label: "无风险", color: "border-success/25 bg-success/10 text-success" },
  };
  const scene = (code: unknown) => ["query_security_check", "query_security_check_pro"].includes(str(code)) ? "用户输入" : ["response_security_check", "response_security_check_pro"].includes(str(code)) ? "模型输出" : code === "card_security_check" ? "卡片内容" : "场景未分类";

  return <RightDrawer title="用户安全行为" description={str(account.account_id)} onClose={close}>
    <div className="grid gap-5"><State read={read} />{read.data && <>
      <dl className="grid grid-cols-2 gap-4 text-sm">{[["检测请求", count(user.record_count)], ["检出风险", count(user.risk_count)], ["风险检出率", rate(user.risk_rate)], ["检测活跃天", count(user.active_days)], ["最近检测", time(user.last_detected_at)], ["租户", str(user.tenant_id)]].map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-all font-medium">{value}</dd></div>)}</dl>
      <section className="grid gap-3 border-t pt-4"><h3 className="text-sm font-semibold">检测趋势</h3><SafetyTrend trend={rows(read.data.trend)} available={Number(user.record_count) > 0} /></section>
      <section className="grid gap-3 border-t pt-4"><h3 className="text-sm font-semibold">审核场景</h3><BehaviorDistribution stages={rows(read.data.stages)} available={Number(user.record_count) > 0} /></section>
      <section aria-label="最近记录" className="grid gap-4 border-t pt-4"><h3 className="text-sm font-semibold">最近记录</h3>{recordGroups.size ? [...recordGroups].map(([day, records]) => <div key={day} className="grid gap-2"><h4 className="text-xs font-medium text-muted-foreground">{day}</h4><ol className="ml-1 border-l border-border">{records.map(item => {
        const risk = riskStates[str(item.risk_level)] ?? { label: "风险未确认", color: "bg-muted text-muted-foreground" };
        const isInput = ["query_security_check", "query_security_check_pro"].includes(str(item.service_code));
        const summary = isInput ? str(item.input_summary).trim() : "";
        return <li key={str(item.id)} className="relative ml-3 even:bg-muted/30"><span aria-hidden="true" className="absolute -left-[17px] top-4 size-2 rounded-full border-2 border-background bg-muted-foreground/60" /><Link to="/$module" params={{ module: "content-audits" }} search={{ tab: "conversation", record_id: str(item.id) }} aria-label={`查看 ${time(item.request_time)} 的检测记录`} className="grid min-w-0 gap-2 rounded-md px-2 py-2.5 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><div className="flex min-w-0 items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-3"><time dateTime={str(item.request_time)} className="shrink-0 text-xs tabular-nums text-muted-foreground">{item.request_time ? new Date(str(item.request_time)).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false }) : "—"}</time><span className="text-xs">{scene(item.service_code)}</span></div><Badge variant="outline" className={`shrink-0 text-[10px] ${risk.color}`}>{risk.label}</Badge></div><p className={`line-clamp-2 break-words text-xs leading-relaxed ${summary ? "text-foreground/80" : "text-muted-foreground"}`}>{summary || (isInput ? "未提供用户输入摘要" : scene(item.service_code) === "模型输出" ? "此条为模型输出记录" : "未提供用户输入摘要")}</p><span className="justify-self-end text-[10px] text-primary">查看记录</span></Link></li>;
      })}</ol></div>) : <p className="rounded-md bg-muted/30 px-3 py-5 text-center text-xs text-muted-foreground">暂无最近检测记录</p>}</section>
      <section aria-label="风险标签排行" className="grid gap-4 border-t pt-4"><div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">风险标签</h3><AuditScopeInfo label="风险标签统计口径"><p>同一请求可命中多个标签。横条以最高命中次数为基准，不表示风险占比。</p></AuditScopeInfo></div>{riskLabels.length ? <ol className="grid gap-4">{riskLabels.map((item, index) => <li key={str(item.label)} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 gap-y-2"><span className="pt-0.5 text-[10px] tabular-nums text-muted-foreground">{String(index + 1).padStart(2, "0")}</span><div className="flex min-w-0 items-start justify-between gap-3 text-xs"><span className="min-w-0 break-words">{str(item.label)}</span><span className="shrink-0 tabular-nums font-medium">{count(item.count)}<span className="ml-1 font-normal text-muted-foreground">次</span></span></div><div className="col-start-2 h-1.5 overflow-hidden rounded-full bg-muted"><div data-label-bar={str(item.label)} className="h-full rounded-full" style={{ width: `${Number(item.count) / maxLabelCount * 100}%`, background: seriesColor(index) }} /></div></li>)}</ol> : <p className="rounded-md bg-muted/30 px-3 py-5 text-center text-xs text-muted-foreground">暂无风险标签</p>}</section>
    </>}</div>
  </RightDrawer>;
}

export function AuditUsersPage() {
  const demo = useAuditDemo();
  const {token}=useAdmin();
  const [exporting,setExporting]=useState(false),[exportMessage,setExportMessage]=useState("");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [risk, setRisk] = useState("all");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [selected, setSelected] = useState<Row>();
  const [detailMode, setDetailMode] = useState(demo);
  useEffect(() => { setSelected(undefined); setPage(1); setQuery(""); setSearch(""); setRisk("all"); setExportMessage(""); }, [demo]);
  const params = new URLSearchParams({ page: String(page), page_size: String(size), risk });
  if (search) params.set("q", search);
  const read = useSafetyRead("/users?" + params);
  const data = read.data, summary = object(data?.summary);
  const participants = Number(summary.participant_count);
  const hasLinked = Number(summary.linked_count) > 0;
  const items = rows(data?.items);
  const showUnlinked = object(data?.visibility).unlinked === true;
  const associationCoverage = summary.linked_count != null && Number(summary.record_count) > 0 ? Number(summary.linked_count) / Number(summary.record_count) : null;
  const metrics = [
    { label: '已同步', field: 'record_count', scope: '近30天、本地已同步且在当前可见范围内的检测记录数，包含已关联与待关联记录。' },
    { label: '已关联', field: 'linked_count', scope: '近30天、已同时关联租户和账号的检测记录数；不按用户去重。' },
    ...(showUnlinked ? [{ label: '待关联', field: 'unlinked_count', scope: '近30天、尚未同时关联租户和账号的检测记录数；这些记录不计入用户行为。' }] : []),
    { label: '关联用户', field: 'participant_count', scope: '近30天有已关联检测记录的去重用户数，按租户与账号组合去重；不代表全站登录活跃用户。' },
  ];
  const summaryTrend=rows(data?.summary_trend),comparison=object(data?.summary_comparison);
  const columns:DataColumn<Row>[]=[
   {id:'account',header:'账号 / 租户',cell:item=><div className="break-all"><span className="block font-medium">{str(item.account_id)}</span><span className="text-xs text-muted-foreground">{str(item.tenant_id)}</span></div>},
   {id:'requests',header:'检测请求',align:'end',defaultWidth:110,cell:item=>count(item.record_count)},
   {id:'risk',header:'检出风险',align:'end',defaultWidth:110,cell:item=>count(item.risk_count)},
   {id:'rate',header:'风险率',align:'end',defaultWidth:110,cell:item=>rate(item.risk_rate)},
   {id:'days',header:'检测活跃天',align:'end',defaultWidth:120,cell:item=>count(item.active_days)},
   {id:'last',header:'最近检测',defaultWidth:185,cell:item=>time(item.last_detected_at)},
   {id:'actions',header:'操作',fixed:true,defaultWidth:100,cell:item=><Button size="sm" variant="ghost" onClick={()=>{setDetailMode(demo);setSelected(item);}}>查看画像</Button>},
  ];
  const table=useTableColumns('business','security-audit-users',columns);
  async function exportUsers(){
   if(exporting)return;setExporting(true);setExportMessage('');
   const filters=new URLSearchParams({risk});if(search)filters.set('q',search);
   try{const total=await downloadAuditCsv(token,'/users/export?'+filters,demo);setExportMessage(`已导出 ${total} 个账号。`);}catch(error){setExportMessage((error as Error).message);}finally{setExporting(false);}
  }
  return <>

    <State read={read} />
    <div className={`grid gap-3 sm:grid-cols-2 ${showUnlinked ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>{metrics.map((metric,index)=><ListPanel key={metric.field} label={metric.label}><div className="flex h-6 items-center gap-2"><h2 className="text-xs text-muted-foreground">{metric.label}</h2><AuditScopeInfo label={metric.label+"统计口径"}><p>{metric.scope}</p>{metric.field === "linked_count" && <p>关联覆盖按同一日期与可见范围的已关联检测数除以已同步检测数计算，仅完整可见待关联记录时展示。卡片上下文关联不代表卡片内容已审核；对话关联与卡片上下文可能重叠，不可相加。</p>}<p>{metric.field === "participant_count" ? "折线为每日去重用户数，不可逐日相加。近7日参与按各期独立去重。" : "折线为每日记录数，近7日新增为该期检测记录数。"}增减比较截至昨日的7个完整北京自然日与前7日，不是30日存量环比。</p><p>覆盖不完整显示—；零基数增加显示新增，均为零显示持平。</p></AuditScopeInfo>{metric.field === "linked_count" && showUnlinked && <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground">关联覆盖 <span className="font-medium tabular-nums text-foreground">{rate(associationCoverage)}</span></span>}</div><div className="flex min-w-0 items-center gap-3"><p className="shrink-0 text-3xl font-semibold tracking-tight tabular-nums">{count(summary[metric.field])}</p><div className="min-w-0 flex-1"><MetricMiniTrend items={summaryTrend} field={metric.field} label={metric.label} color={seriesColor(index)} /></div></div><MetricChange value={object(comparison[metric.field])} users={metric.field==='participant_count'} /></ListPanel>)}</div>
    <div className="grid min-w-0 items-stretch gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]"><ListPanel label="已关联行为趋势"><SafetyTrend trend={rows(data?.trend)} available={hasLinked} ready={!!data} renderHeader={legend => <div className="mb-3 grid gap-3"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-semibold">已关联行为趋势</h2>{legend}</div><p className="text-right text-xs text-muted-foreground">{count(summary.linked_count)} 次检测 · {count(summary.linked_risk_count)} 次风险</p></div>} /></ListPanel>
      <ListPanel label="审核场景分布"><div className="flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">已关联审核场景</h2></div><BehaviorDistribution stages={rows(data?.stages)} available={hasLinked} /><dl className="grid grid-cols-3 gap-3 border-t pt-4 text-xs">{[["已关联检测", count(summary.linked_count)], ["检出风险", count(summary.linked_risk_count)], ["风险检出率", rate(summary.risk_rate)]].map(([label, value]) => <div key={label} className="grid gap-2"><dt className="text-muted-foreground">{label}</dt><dd className="text-base font-semibold tabular-nums">{value}</dd></div>)}</dl></ListPanel>
    </div>
    <ListPanel label="用户行为明细"><ListToolbar embedded refresh={read.refresh} loading={read.loading} actions={<Button size="sm" variant="outline" disabled={exporting||!data||!!read.error} onClick={()=>void exportUsers()}>{exporting?"正在导出…":"导出 CSV"}</Button>}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setPage(1); }}><FilterField label="账号"><Input value={query} placeholder="搜索账号编号" onChange={event => setQuery(event.target.value)} /></FilterField><Button size="sm" type="submit" variant="outline">查询</Button></form>
      <FilterField label="风险记录"><SelectControl value={risk} onValueChange={value => { setRisk(value); setPage(1); }}><option value="all">全部账号</option><option value="risk">有风险记录</option></SelectControl></FilterField>
    </ListToolbar>
      {exportMessage&&<p role="status" className="text-xs text-muted-foreground">{exportMessage}</p>}
      <DataTable tableLabel="用户安全行为列表" rows={items} columns={table.visibleColumns} columnEditor={table.editor} sizing={table.sizing} rowOffset={(page-1)*size} rowKey={item=>JSON.stringify([item.tenant_id,item.account_id])} loading={read.loading && !read.data} empty={<div className="grid min-h-36 justify-items-center content-center gap-3 text-center"><p className="text-sm">{!data?'数据待读取':participants===0&&!search&&risk==='all'?'暂无已关联用户数据':'没有符合条件的账号'}</p>{data&&participants===0&&!search&&risk==='all'&&<Button variant="outline" size="sm" asChild><Link to="/$module" params={{module:'content-audits'}} search={{tab:"conversation"}}>查看审计记录</Link></Button>}</div>} />
      {data && <ListPagination page={page} pageSize={size} lastVisitedPage={Math.max(1,Math.ceil(Number(data.total)/size))} count={items.length} total={Number(data.total)} loading={read.loading} hasPrevious={page > 1} hasNext={page * size < Number(data.total)} onPageChange={setPage} onPageSizeChange={value => { setSize(value); setPage(1); }} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} />}
    </ListPanel>
    {selected && detailMode === demo && <UserBehaviorDetail key={str(selected.tenant_id) + ":" + str(selected.account_id)} account={selected} close={() => setSelected(undefined)} />}
  </>;
}
