import { useId } from "react";
import { Link } from "@tanstack/react-router";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { ListPanel } from "@xinyuzhou/admin-ui";
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { object, rows, str, type Row } from "./infra/api";
import { chartGrid, chartTooltipStyle, seriesColor } from "./shared/charts/chart-style";
import shield from "@/assets/icons/audit-shield.svg?raw";
import "./security-audit-dashboard.css";

const value = (raw: unknown) => raw == null ? "—" : Number(raw).toLocaleString("zh-CN");
const percent = (part: unknown, total: unknown) => part != null && Number(total) > 0 ? (Number(part) / Number(total) * 100).toFixed(1) + "%" : "—";
const at = (raw: unknown) => raw ? new Date(str(raw)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "尚无记录";
const dimensionNames = ["内容合规", "敏感数据", "提示词攻击", "恶意 URL", "模型幻觉"];
function RouteButton({ module, children }: { module: string; children: string }) {
  return <Button size="sm" variant="ghost" asChild><Link to="/$module" params={{ module }} search={{}}>{children}</Link></Button>;
}
function SectionTitle({ title, note }: { title: string; note?: string }) {
  return <div className="audit-section-title"><h2>{title}</h2>{note && <span>{note}</span>}</div>;
}

/** No zero filling: unobserved days remain null all the way into Recharts. */
export function AuditSparkline({ items, field, label, color }: { items: Row[]; field: string; label: string; color: string }) {
  const id = "audit-spark-" + useId().replace(/:/g, "");
  const available = items.some(item => item[field] != null && (item.observed === true || item.complete === true));
  return <div className="audit-sparkline" aria-label={`${label}近30天趋势`}>
    {available ? <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 210, height: 86 }}>
      <AreaChart data={items} margin={{ top: 8, right: 2, bottom: 4, left: 2 }} accessibilityLayer>
        <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={0.2} /><stop offset="100%" stopColor={color} stopOpacity={0} /></linearGradient></defs>
        <CartesianGrid {...chartGrid} horizontalCoordinatesGenerator={({ height }) => [height - 5]} />
        <XAxis dataKey="date" hide />
        <Tooltip isAnimationActive={false} contentStyle={chartTooltipStyle} labelFormatter={label => str(label)} formatter={raw => [value(raw) + " 次", label]} />
        <Area type="linear" dataKey={field} name={label} stroke={color} strokeWidth={2} fill={`url(#${id})`} connectNulls={false} isAnimationActive={false} dot={items.filter(item => item[field] != null).length === 1 ? { r: 3 } : false} activeDot={{ r: 3 }} />
      </AreaChart>
    </ResponsiveContainer> : <div className="audit-spark-empty"><span>等待同步数据</span><i /></div>}
  </div>;
}

function AuditFlow({ data }: { data?: Row }) {
  const id = "audit-flow-" + useId().replace(/:/g, "");
  const state = object(data?.state);
  const health = object(data?.health);
  const stages = rows(data?.stages);
  const dimensions = rows(data?.dimensions);
  const ordered = dimensionNames.map(name => dimensions.find(item => item.name === name) ?? { name });
  const sources = [["用户输入", "input"], ["模型输出", "output"], ["环节未确认", "unknown"]];
  const status = !data ? "状态待读取" : health.credential_configured === false ? "等待接入凭据" : state.status === "running" ? "正在同步结果" : state.status === "failed" ? "最近同步失败" : Number(data.total) > 0 ? "已有审计记录" : "等待首次数据";
  return <ListPanel label="安全审计覆盖">
    <div className="audit-section-title"><h2>安全审计覆盖</h2><Badge>只读审计</Badge></div>
    <div className="audit-flow-container">
      <div className="audit-flow" aria-label="云端检测记录经本地审计收集，按检测维度展示请求与风险">
        <svg className="audit-flow-lines" viewBox="0 0 900 440" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id={id} x1="0" y1="0" x2="1" y2="0"><stop stopColor="var(--primary)" stopOpacity="0.13" /><stop offset="55%" stopColor="var(--primary)" stopOpacity="0.6" /><stop offset="100%" stopColor="var(--chart-2)" stopOpacity="0.18" /></linearGradient></defs>
          {[120, 220, 320].map(y => <g key={y}><path d={`M 170 ${y} C 250 ${y}, 255 220, 329 220`} stroke={y === 320 ? "var(--border)" : `url(#${id})`} strokeWidth="8" opacity={y === 320 ? .12 : .2} fill="none" /><path d={`M 170 ${y} C 250 ${y}, 255 220, 329 220`} stroke={y === 320 ? "var(--border)" : `url(#${id})`} strokeWidth="1.2" fill="none" /><circle cx="170" cy={y} r="3" fill="var(--primary)" opacity=".45" /></g>)}
          {[85, 155, 225, 295, 365].map(y => <g key={y}><path d={`M 403 220 C 460 220, 460 ${y}, 527 ${y}`} stroke={`url(#${id})`} strokeWidth="8" opacity=".18" fill="none" /><path d={`M 403 220 C 460 220, 460 ${y}, 527 ${y}`} stroke={`url(#${id})`} strokeWidth="1.2" fill="none" /><circle cx="527" cy={y} r="3" fill="var(--primary)" opacity=".4" /></g>)}
        </svg>
        <div className="audit-flow-source-heading"><span className="audit-eyebrow">检测来源</span><strong>阿里云 AI 安全护栏</strong></div>
        <div className="audit-flow-sources">{sources.map(([name, stage], index) => <div key={stage} className={`audit-source-node audit-source-node-${index}`}><span className="audit-source-mark" aria-hidden="true">{stage === "input" ? "入" : stage === "output" ? "出" : "?"}</span><div><span>{name}</span><strong>{value(stages.find(item => item.id === stage)?.total)}<small> 次</small></strong></div></div>)}</div>
        <div className="audit-flow-hub"><div className="audit-shield-orbit"><div className="audit-shield" aria-hidden="true" dangerouslySetInnerHTML={{ __html: shield }} /></div><strong>安全审计</strong><span>云端检测结果</span><Badge>{status}</Badge></div>
        <section className="audit-flow-dimensions" aria-label="防护维度请求与风险"><div className="audit-dimension-heading"><span>检测维度</span><span>请求</span><span>风险</span></div>{ordered.map((item, index) => <div className="audit-dimension-row" key={str(item.name)}><span className={`audit-dimension-mark audit-dimension-mark-${index}`} aria-hidden="true">{String(index + 1).padStart(2, "0")}</span><span>{str(item.name)}</span><strong className={item.total == null ? "audit-unknown" : ""}>{value(item.total)}</strong><strong className={item.risk_count == null ? "audit-unknown" : Number(item.risk_count) > 0 ? "audit-risk-count" : ""}>{value(item.risk_count)}</strong></div>)}</section>
      </div>
    </div>
    <div className="audit-flow-legend" aria-hidden="true"><span>检测结果接入</span><i /><span>本地审计关联</span><i /><span>维度与风险分析</span></div>

  </ListPanel>;
}

function AuditDashboardCard({ data }: { data?: Row }) {
  const trend = rows(data?.trend);
  const labels = rows(data?.top_labels).slice(0, 5);
  const highest = Math.max(...labels.map(item => Number(item.count)), 1);
  return <ListPanel label="审计数据看板">
    <SectionTitle title="数据看板" note="最近 30 天" />
    <section className="audit-metric-row" aria-label="已同步检测记录"><div><span>已同步检测记录</span><strong>{value(data?.total)}</strong></div><AuditSparkline items={trend} field="total" label="检测请求" color={seriesColor(1)} /></section>
    <section className="audit-metric-row" aria-label="检出风险"><div><span>检出风险</span><strong className={Number(data?.risk_count) > 0 ? "text-warning" : ""}>{value(data?.risk_count)}</strong><small>检出率 {percent(data?.risk_count, data?.total)}</small></div><AuditSparkline items={trend} field="risk_count" label="检出风险" color={seriesColor(1)} /></section>
    <section className="audit-ranking" aria-label="风险标签 TOP 5"><SectionTitle title="风险标签 TOP 5" />{labels.length ? <ol>{labels.map((item, index) => <li key={str(item.label)}><div className="audit-ranking-label"><span className="audit-ranking-position">{index + 1}</span><span title={str(item.label)}>{str(item.label)}</span><strong>{value(item.count)}<small> 次</small></strong></div><div className="audit-ranking-track"><div style={{ width: `${Number(item.count) / highest * 100}%`, background: seriesColor(index + 1) }} /></div></li>)}</ol> : <div className="audit-ranking-empty"><span className="audit-empty-bars" aria-hidden="true"><i /><i /><i /></span><p>{Number(data?.total) > 0 && Number(data?.risk_count) === 0 ? "当前已同步范围未检出风险标签" : "暂无风险标签"}</p></div>}</section>
  </ListPanel>;
}

export function AuditOverview({ data }: { data?: Row }) {
  const state = object(data?.state), health = object(data?.health), association = object(data?.association);
  const task = state.enabled == null ? "调度状态未提供" : !state.enabled ? "自动同步已暂停" : health.scheduler_enabled ? "后台自动同步" : "等待调度就绪";
  return <div className="audit-overview">
    <div className="audit-overview-main"><AuditFlow data={data} /><AuditDashboardCard data={data} /></div>
    <div className="audit-overview-bottom"><ListPanel label="服务容量"><SectionTitle title="服务容量" note="未接入" /><div className="audit-capacity"><div><span>当前 QPS</span><strong>—</strong></div><div><span>QPS 容量</span><strong>—</strong></div><div className="audit-capacity-placeholder" aria-hidden="true" /></div></ListPanel>
      <ListPanel label="日志同步状态"><SectionTitle title="日志同步状态" note={task} /><dl className="audit-sync-facts"><div><dt>最近成功同步</dt><dd>{at(state.last_success_at)}</dd></div><div><dt>历史同步至</dt><dd>{at(state.watermark)}</dd></div></dl><div className="audit-sync-footer"><RouteButton module="audit-settings">管理接入与同步</RouteButton></div></ListPanel></div>
    <div className="audit-association-strip"><span>业务关联率 <strong>{percent(data?.linked_count, data?.total)}</strong></span><span>卡片上下文 <strong>{value(association.card_context_count)}</strong></span><span>已关联对话 <strong>{value(association.conversation_count)}</strong></span><span>未关联日志 <strong>{value(data?.unlinked_count)}</strong></span><RouteButton module="conversation-audits">查看检测记录</RouteButton></div>
    <details className="audit-scope-details"><summary>统计口径</summary><div><p>仅统计近 30 天本地已同步记录，按检测请求去重。未同步日期留空，未完整同步的日期仅展示已获取的数据。</p><p>连线表示结果归集关系，不代表实时拦截已启用。— 表示覆盖计数未知；卡片上下文关联不代表卡片图文已审核。</p><p>同一请求可命中多个标签；横条按命中次数对比，以最高项为基准，不表示风险占比。</p></div></details>
  </div>;
}
