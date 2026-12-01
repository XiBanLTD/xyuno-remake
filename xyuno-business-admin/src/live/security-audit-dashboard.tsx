import { Link } from "@tanstack/react-router";
import { ListPanel } from "@xinyuzhou/admin-ui";
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { object, rows, str, type Row } from "./infra/api";
import { DashboardTrend } from "./domains/analytics/dashboard-trend";

const value = (raw: unknown) => raw == null ? "—" : Number(raw).toLocaleString("zh-CN");
const percent = (part: unknown, total: unknown) => part != null && Number(total) > 0 ? (Number(part) / Number(total) * 100).toFixed(1) + "%" : "—";
const at = (raw: unknown) => raw ? new Date(str(raw)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "尚无记录";
function RouteButton({ module, children }: { module: string; children: string }) {
  return <Button size="sm" variant="ghost" asChild><Link to="/$module" params={{ module }} search={{}}>{children}</Link></Button>;
}
function SectionTitle({ title, note }: { title: string; note?: string }) {
  return <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-semibold">{title}</h2>{note && <span className="text-xs text-muted-foreground">{note}</span>}</div>;
}
export function AuditOverview({ data }: { data?: Row }) {
  const state = object(data?.state);
  const health = object(data?.health);
  const latest = state.last_success_at;
  const total = data?.total;
  const risks = data?.risk_count;
  const dimensions = rows(data?.dimensions);
  const fallbackDimensions: Row[] = ["内容合规", "敏感数据", "提示词攻击", "恶意 URL", "模型幻觉"].map(name => ({ name }));
  const rawTrend = rows(data?.trend);
  const trend = rawTrend.some(item => item.observed === true || item.complete === true) ? rawTrend.map(item => ({ ...item, day: item.date })) : [];
  const labels = rows(data?.top_labels);
  const association = object(data?.association);
  const stages = rows(data?.stages);
  const stageCount = (id: string) => stages.find(stage => stage.id === id)?.total;
  const metrics = [
    { label: "已同步检测记录", number: value(total), note: "最近 30 天 · 本地已同步请求", tone: "" },
    { label: "检出风险", number: value(risks), note: "按检测请求去重", tone: Number(risks) > 0 ? "text-warning" : "" },
    { label: "风险检出率", number: percent(risks, total), note: "风险请求 / 已同步请求", tone: "" },
    { label: "业务关联率", number: percent(data?.linked_count, total), note: `${value(data?.linked_count)} 条已关联 · ${value(data?.unlinked_count)} 条未关联`, tone: "" },
  ];
  return <>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{metrics.map(metric => <ListPanel key={metric.label} label={metric.label}><h2 className="text-sm text-muted-foreground">{metric.label}</h2><p className={`text-3xl font-semibold tracking-tight tabular-nums ${metric.tone}`}>{metric.number}</p><p className="text-xs text-muted-foreground">{metric.note}</p></ListPanel>)}</div>
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-12">
      <div className="min-w-0 xl:col-span-7"><ListPanel label="安全审计覆盖"><SectionTitle title="安全审计覆盖" note="已同步结果 · 只读审计" />
        <div className="grid gap-4 md:grid-cols-[1fr_1fr_1.6fr]">
          <section className="grid content-start gap-3"><h3 className="text-xs font-medium text-muted-foreground">01　接入来源与关联</h3>
            <div className="grid gap-3 rounded-lg border bg-muted/20 p-3"><span className="text-sm font-medium">阿里云 AI 安全护栏</span><Badge>{total == null ? "等待数据" : Number(total) ? "已有检测日志" : "暂无检测日志"}</Badge><span className="text-xs leading-5 text-muted-foreground">同步云端已完成的检测结果</span></div>
            {[["卡片上下文", association.card_context_count, "card-audits"], ["已关联对话", association.conversation_count, "conversation-audits"], ["未关联日志", data?.unlinked_count, "conversation-audits"]].map(([name, count, module]) => <div key={str(name)} className="rounded-lg border px-3 py-2"><div className="flex justify-between gap-2 text-xs"><span>{str(name)}</span><span className="font-medium tabular-nums">{value(count)}</span></div><RouteButton module={str(module)}>{module === "card-audits" ? "查看卡片审计" : "查看检测记录"}</RouteButton></div>)}
          </section>
          <section className="grid content-start gap-3"><h3 className="text-xs font-medium text-muted-foreground">02　审核环节</h3><div className="grid gap-4 rounded-lg border border-primary/25 bg-primary/5 p-3"><div><h4 className="text-sm font-semibold">AI 安全护栏</h4><p className="mt-1 text-xs leading-5 text-muted-foreground">按检测请求关联业务</p></div>{[["用户输入", stageCount("input")], ["模型输出", stageCount("output")], ["环节未确认", stageCount("unknown")]].map(([name, count]) => <div key={str(name)} className="flex flex-wrap justify-between gap-2 border-t border-primary/15 pt-3 text-xs"><span>{str(name)}</span><strong className="font-medium tabular-nums">{value(count)}</strong></div>)}</div><p className="text-xs leading-5 text-muted-foreground">卡片关联表示请求的业务上下文，不代表卡片图文已完成审核。</p></section>
          <section className="grid content-start gap-3"><h3 className="text-xs font-medium text-muted-foreground">03　防护维度</h3><div className="overflow-hidden rounded-lg border"><div className="grid grid-cols-[1fr_3rem_3rem] gap-2 bg-muted/50 px-3 py-2 text-xs text-muted-foreground"><span title="— 表示检测覆盖计数未知，不等于零请求或零风险">检测维度</span><span className="text-right">请求</span><span className="text-right">风险</span></div>{(dimensions.length ? dimensions : fallbackDimensions).map(item => <div key={str(item.name)} className="grid min-h-16 grid-cols-[1fr_3rem_3rem] items-center gap-2 border-t px-3 py-2 text-xs"><div><p className="font-medium">{str(item.name)}</p></div><span className="text-right tabular-nums">{value(item.total)}</span><span className={`text-right tabular-nums ${Number(item.risk_count) > 0 ? "text-warning" : ""}`}>{value(item.risk_count)}</span></div>)}</div></section>
        </div><p className="border-t pt-3 text-xs leading-5 text-muted-foreground">— 表示检测覆盖计数未知。当前为历史结果审计；实际拦截状态与实时防护规则尚未接入。</p>
      </ListPanel></div>
      <div className="grid min-w-0 gap-4 xl:col-span-5">
        <ListPanel label="请求与风险趋势"><SectionTitle title="请求与风险趋势" note="最近 30 天 · 北京时间" />{trend.length ? <><DashboardTrend items={trend} fields={["total", "risk_count"]} periodField="day" seriesLabels={{ total: "检测请求", risk_count: "检出风险" }} units="次" detail={false} /><p className="text-xs leading-5 text-muted-foreground">未同步日期留空，未完整同步的日期仅展示已获取的数据。</p></> : <div role="status" className="grid min-h-48 content-center gap-2 rounded-lg bg-muted/20 px-4 text-center"><p className="text-sm">暂无可展示的检测趋势</p><p className="text-xs leading-5 text-muted-foreground">历史结果同步后展示请求与风险变化，未同步日期不视为零风险。</p></div>}</ListPanel>
        <ListPanel label="风险标签 TOP 5"><SectionTitle title="风险标签 TOP 5" note="最近 30 天" />{labels.length ? <ol className="grid gap-3">{labels.slice(0, 5).map((item, index) => <li key={str(item.label)} className="flex min-w-0 items-center gap-3 text-sm"><span className="grid size-6 shrink-0 place-items-center rounded bg-muted text-xs text-muted-foreground">{index + 1}</span><span className="min-w-0 flex-1 break-words">{str(item.label)}</span><span className="tabular-nums">{value(item.count)} 次</span></li>)}</ol> : <div className="grid min-h-28 content-center gap-2 text-center"><p className="text-sm">{Number(total) > 0 && Number(risks) === 0 ? "当前已同步范围未检出风险标签" : "暂无风险标签"}</p><p className="text-xs text-muted-foreground">{Number(total) > 0 ? "仅反映已同步范围，后续结果仍将持续更新。" : "同步检测结果后，在此查看主要风险标签。"}</p></div>}<p className="border-t pt-3 text-xs text-muted-foreground">同一请求可能命中多个标签，标签次数不相加为请求总量。</p></ListPanel>
      </div>
    </div>
    <div className="grid gap-4 lg:grid-cols-2"><ListPanel label="服务容量"><SectionTitle title="服务容量" note="阿里云监测" /><div className="grid grid-cols-2 gap-4"><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">当前 QPS</p><p className="mt-2 text-2xl font-semibold">—</p></div><div className="rounded-lg bg-muted/30 p-4"><p className="text-xs text-muted-foreground">QPS 容量</p><p className="mt-2 text-2xl font-semibold">—</p></div></div><p className="text-xs text-muted-foreground">尚未接入容量监测。检测日志数量不能推算实时负载。</p></ListPanel>
      <ListPanel label="日志同步健康"><SectionTitle title="日志同步健康" note={state.status === "running" ? "同步中" : state.status === "failed" ? "最近同步失败" : latest ? "已同步" : "等待首次同步"} /><dl className="grid gap-4 text-sm sm:grid-cols-2">{[["最近成功", at(latest)], ["历史同步至", at(state.watermark)], ["近 30 天本地日志", value(total)], ["当前任务", state.enabled == null ? "调度状态未提供" : !state.enabled ? "自动同步已暂停" : health.scheduler_enabled ? `后台逐页追赶 · 追平后每 ${value(health.interval_minutes)} 分钟检查` : state.enabled ? "等待后台调度就绪" : "自动同步已暂停"]].map(([label, content]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-2 break-words font-medium">{content}</dd></div>)}</dl><div className="flex justify-end"><RouteButton module="audit-settings">管理接入与同步</RouteButton></div></ListPanel></div>
    <p className="text-xs leading-5 text-muted-foreground">统计基于本地已同步的检测结果；检出风险不代表已实际拦截或已确认违规。</p>
  </>;
}
