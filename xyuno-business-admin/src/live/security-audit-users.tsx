import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { DeferredLoading, FilterField, ListPanel, SelectControl } from "@xinyuzhou/admin-ui";
import { RightDrawer } from "@/components/shared/right-drawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { object, rows, str, type Row } from "./infra/api";
import { AuditDataMode, useAuditData, useAuditDemo } from "./security-audit-data";
import { ListToolbar } from "./shared/lists/list-toolbar";
import { ListPagination } from "./shared/lists/list-pagination";
import { DashboardTrend } from "./domains/analytics/dashboard-trend";
import { seriesColor } from "./shared/charts/chart-style";

const count = (value: unknown) => value == null ? "—" : Number(value).toLocaleString("zh-CN");
const rate = (value: unknown) => value == null ? "—" : (Number(value) * 100).toFixed(1) + "%";
const time = (value: unknown) => value ? new Date(str(value)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";
function useSafetyRead(path: string) { return useAuditData(path); }

function State({ read }: { read: ReturnType<typeof useSafetyRead> }) {
  return <>{read.error && <p role="alert" className="text-sm text-destructive">{read.error}</p>}{read.loading && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取…</p></DeferredLoading>}</>;
}
function SafetyTrend({ trend, available, ready = true }: { trend: Row[]; available: boolean; ready?: boolean }) {
  if (!ready) return <div className="grid min-h-52 place-items-center rounded-lg bg-muted/15"><p className="text-sm text-muted-foreground">行为数据待读取</p></div>;
  return available ? <DashboardTrend items={trend.map(item => ({ ...item, day: item.date }))} fields={["total", "risk_count"]} periodField="day" seriesLabels={{ total: "检测请求", risk_count: "检出风险" }} units="次" detail={false} /> : <div className="grid min-h-52 place-items-center rounded-lg bg-muted/15"><p className="text-sm text-muted-foreground">暂无已关联用户数据</p></div>;
}
function BehaviorDistribution({ stages, available }: { stages: Row[]; available: boolean }) {
  const ordered = [...(stages.some(stage => stage.id === "card") ? [{ id: "card", label: "卡片内容" }] : []), { id: "input", label: "用户输入" }, { id: "output", label: "模型输出" }, { id: "unknown", label: "未分类" }];
  const total = stages.reduce((sum, item) => sum + Number(item.total), 0);
  return <div className="grid gap-4">{ordered.map((item, index) => {
    const stage = stages.find(stage => stage.id === item.id);
    const width = available && total ? Number(stage?.total ?? 0) / total * 100 : 0;
    return <div key={item.id} className="grid gap-2"><div className="flex justify-between gap-3 text-xs"><span>{item.label}</span><span className="tabular-nums">{available ? count(stage?.total) : "—"}</span></div><div className="h-2 overflow-hidden rounded-full bg-muted">{available && <div className="h-full rounded-full" style={{ width: width + "%", background: seriesColor(index) }} />}</div></div>;
  })}</div>;
}
function UserBehaviorDetail({ account, close }: { account: Row; close: () => void }) {
  const params = new URLSearchParams({ tenant_id: str(account.tenant_id) });
  const read = useSafetyRead("/users/" + encodeURIComponent(str(account.account_id)) + "?" + params);
  const user = object(read.data?.user);
  return <RightDrawer title="用户安全行为" description={str(account.account_id)} onClose={close}>
    <div className="grid gap-5"><State read={read} />{read.data && <>
      <dl className="grid grid-cols-2 gap-4 text-sm">{[["检测请求", count(user.record_count)], ["检出风险", count(user.risk_count)], ["风险检出率", rate(user.risk_rate)], ["检测活跃天", count(user.active_days)], ["最近检测", time(user.last_detected_at)], ["租户", str(user.tenant_id)]].map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-all font-medium">{value}</dd></div>)}</dl>
      <section className="grid gap-3 border-t pt-4"><h3 className="text-sm font-semibold">检测趋势</h3><SafetyTrend trend={rows(read.data.trend)} available={Number(user.record_count) > 0} /></section>
      <section className="grid gap-3 border-t pt-4"><h3 className="text-sm font-semibold">审核场景</h3><BehaviorDistribution stages={rows(read.data.stages)} available={Number(user.record_count) > 0} /></section>
      {rows(read.data.recent_records).length > 0 && <section className="grid gap-3 border-t pt-4"><h3 className="text-sm font-semibold">最近记录</h3><ul className="divide-y text-xs">{rows(read.data.recent_records).map(item => <li key={str(item.id)} className="flex justify-between gap-3 py-2"><span>{time(item.request_time)}</span><span>{item.risk_level === "none" ? "无风险" : "检出风险"}</span></li>)}</ul></section>}
      <section className="grid gap-3 border-t pt-4"><h3 className="text-sm font-semibold">风险标签</h3>{rows(read.data.top_labels).length ? <ul className="grid gap-2 text-sm">{rows(read.data.top_labels).map(item => <li key={str(item.label)} className="flex justify-between gap-3"><span className="min-w-0 break-words">{str(item.label)}</span><span className="shrink-0 tabular-nums">{count(item.count)}</span></li>)}</ul> : <p className="text-xs text-muted-foreground">暂无风险标签</p>}</section>
    </>}</div>
  </RightDrawer>;
}

export function AuditUsersPage() {
  const demo = useAuditDemo();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [risk, setRisk] = useState("all");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [selected, setSelected] = useState<Row>();
  const [detailMode, setDetailMode] = useState(demo);
  useEffect(() => { setSelected(undefined); setPage(1); setQuery(""); setSearch(""); setRisk("all"); }, [demo]);
  const params = new URLSearchParams({ page: String(page), page_size: String(size), risk });
  if (search) params.set("q", search);
  const read = useSafetyRead("/users?" + params);
  const data = read.data, summary = object(data?.summary);
  const participants = Number(summary.participant_count);
  const hasLinked = Number(summary.linked_count) > 0;
  const items = rows(data?.items);
  const showUnlinked = object(data?.visibility).unlinked === true;
  const metrics: [string, unknown][] = [["已同步", summary.record_count], ["已关联", summary.linked_count], ...(showUnlinked ? [["待关联", summary.unlinked_count] as [string, unknown]] : []), ["关联用户", summary.participant_count]];
  return <>
    <AuditDataMode />
    <ListToolbar refresh={read.refresh} loading={read.loading}><span className="text-sm font-medium">安全行为画像</span><span className="text-xs text-muted-foreground">近 30 天 · 已同步数据</span></ListToolbar>
    <State read={read} />
    <div className={`grid gap-3 sm:grid-cols-2 ${showUnlinked ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>{metrics.map(([label, value]) => <ListPanel key={label} label={label}><h2 className="text-xs text-muted-foreground">{label}</h2><p className="text-3xl font-semibold tracking-tight tabular-nums">{count(value)}</p></ListPanel>)}</div>
    <div className="grid min-w-0 gap-4 xl:grid-cols-3"><div className="min-w-0 xl:col-span-2"><ListPanel label="已关联行为趋势"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-semibold">已关联行为趋势</h2><span className="text-xs text-muted-foreground">{count(summary.linked_count)} 次检测 · {count(summary.linked_risk_count)} 次风险</span></div><SafetyTrend trend={rows(data?.trend)} available={hasLinked} ready={!!data} /></ListPanel></div>
      <ListPanel label="审核场景分布"><div className="flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">审核场景</h2><span className="text-xs text-muted-foreground">仅已关联</span></div><BehaviorDistribution stages={rows(data?.stages)} available={hasLinked} /><div className="flex justify-between gap-3 border-t pt-3 text-xs"><span className="text-muted-foreground">风险检出率</span><strong className="font-medium tabular-nums">{rate(summary.risk_rate)}</strong></div></ListPanel>
    </div>
    <ListPanel label="用户行为明细"><ListToolbar embedded refresh={read.refresh} loading={read.loading}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setPage(1); }}><FilterField label="账号"><Input value={query} placeholder="搜索账号编号" onChange={event => setQuery(event.target.value)} /></FilterField><Button size="sm" type="submit" variant="outline">查询</Button></form>
      <FilterField label="风险记录"><SelectControl value={risk} onValueChange={value => { setRisk(value); setPage(1); }}><option value="all">全部账号</option><option value="risk">有风险记录</option></SelectControl></FilterField>
    </ListToolbar>
      {data && !items.length && participants === 0 && !search && risk === "all" ? <div className="grid min-h-36 justify-items-center content-center gap-3 rounded-lg border border-dashed text-center"><p className="text-sm">暂无已关联用户数据</p><Button variant="outline" size="sm" asChild><Link to="/$module" params={{ module: "conversation-audits" }} search={{}}>查看审计记录</Link></Button></div> : <div className="overflow-x-auto rounded-lg border"><Table aria-label="用户安全行为列表"><TableHeader className="bg-muted/65"><TableRow>{["账号 / 租户", "检测请求", "检出风险", "风险率", "检测活跃天", "最近检测", "操作"].map(label => <TableHead key={label} className="whitespace-nowrap">{label}</TableHead>)}</TableRow></TableHeader><TableBody>{items.map(item => <TableRow key={str(item.tenant_id) + ":" + str(item.account_id)}><TableCell className="max-w-60 break-all"><span className="block font-medium">{str(item.account_id)}</span><span className="text-xs text-muted-foreground">{str(item.tenant_id)}</span></TableCell><TableCell>{count(item.record_count)}</TableCell><TableCell>{count(item.risk_count)}</TableCell><TableCell>{rate(item.risk_rate)}</TableCell><TableCell>{count(item.active_days)}</TableCell><TableCell className="whitespace-nowrap">{time(item.last_detected_at)}</TableCell><TableCell><Button size="sm" variant="ghost" onClick={() => { setDetailMode(demo); setSelected(item); }}>查看画像</Button></TableCell></TableRow>)}{data && !items.length && <TableRow><TableCell colSpan={7}><p className="py-12 text-center text-sm text-muted-foreground">没有符合条件的账号</p></TableCell></TableRow>}</TableBody></Table></div>}
      {data && Number(data.total) > 0 && <ListPagination page={page} pageSize={size} count={items.length} total={Number(data.total)} loading={read.loading} hasPrevious={page > 1} hasNext={page * size < Number(data.total)} onPageChange={setPage} onPageSizeChange={value => { setSize(value); setPage(1); }} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} />}
    </ListPanel>
    <details className="text-xs text-muted-foreground"><summary className="w-fit cursor-pointer">统计口径</summary><p className="mt-2 leading-6">仅按可靠关联的审计记录统计行为；检测活跃天与最近检测不代表全站登录活跃。风险不代表违规结论，不推断人口属性或性格。</p></details>
    {selected && detailMode === demo && <UserBehaviorDetail key={str(selected.tenant_id) + ":" + str(selected.account_id)} account={selected} close={() => setSelected(undefined)} />}
  </>;
}
