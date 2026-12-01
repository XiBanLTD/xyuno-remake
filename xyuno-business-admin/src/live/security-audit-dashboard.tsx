import { useEffect, useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { ListPanel, SelectControl } from "@xinyuzhou/admin-ui";
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { object, rows, str, type Row } from "./infra/api";
import { chartGrid, chartTooltipStyle, seriesColor } from "./shared/charts/chart-style";
import shield from "@/assets/icons/audit-shield.svg?raw";
import "./security-audit-dashboard.css";

const value = (raw: unknown) => raw == null ? "—" : Number(raw).toLocaleString("zh-CN");
const percent = (part: unknown, total: unknown) => part != null && Number(total) > 0 ? (Number(part) / Number(total) * 100).toFixed(1) + "%" : "—";
const at = (raw: unknown) => raw ? new Date(str(raw)).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "尚无记录";
export const auditDimensions = [
  { id: "contentModeration", name: "内容合规" },
  { id: "sensitiveData", name: "敏感内容" },
  { id: "promptAttack", name: "提示词攻击" },
  { id: "maliciousUrl", name: "恶意 URL" },
  { id: "modelHallucination", name: "模型幻觉" },
] as const;
export type AuditDimension = "all" | typeof auditDimensions[number]["id"];
export type AuditScenario = "all" | "input" | "output" | "card";
function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const update = () => setReduced(media.matches);
    update(); media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}
function RouteButton({ module, children }: { module: string; children: string }) {
  return <Button size="sm" variant="ghost" asChild><Link to="/$module" params={{ module }} search={{}}>{children}</Link></Button>;
}
function SectionTitle({ title, note }: { title: string; note?: string }) {
  return <div className="audit-section-title"><h2>{title}</h2>{note && <span>{note}</span>}</div>;
}

/** No zero filling: unobserved days remain null all the way into Recharts. */
export function AuditSparkline({ items, field, label, color, motion = true }: { items: Row[]; field: string; label: string; color: string; motion?: boolean }) {
  const id = "audit-spark-" + useId().replace(/:/g, "");
  const available = items.some(item => item[field] != null && (item.observed === true || item.complete === true));
  return <div className="audit-sparkline" aria-label={`${label}近30天趋势`}>
    {available ? <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 210, height: 86 }}>
      <AreaChart data={items} margin={{ top: 8, right: 2, bottom: 4, left: 2 }} accessibilityLayer>
        <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={0.2} /><stop offset="100%" stopColor={color} stopOpacity={0} /></linearGradient></defs>
        <CartesianGrid {...chartGrid} horizontalCoordinatesGenerator={({ height }) => [height - 5]} />
        <XAxis dataKey="date" hide />
        <Tooltip isAnimationActive={false} contentStyle={chartTooltipStyle} labelFormatter={label => str(label)} formatter={raw => [value(raw) + " 次", label]} />
        <Area type="linear" dataKey={field} name={label} stroke={color} strokeWidth={2} fill={`url(#${id})`} connectNulls={false} isAnimationActive={motion} animationDuration={650} animationEasing="ease-out" dot={items.filter(item => item[field] != null).length === 1 ? { r: 3 } : false} activeDot={{ r: 3 }} />
      </AreaChart>
    </ResponsiveContainer> : <div className="audit-spark-empty"><span>等待同步数据</span><i /></div>}
  </div>;
}

function AuditFlow({ data, dimension, onDimensionChange, scenario, onScenarioChange, motion, toggleMotion, reduced }: {
  data?: Row; dimension: AuditDimension; onDimensionChange: (value: AuditDimension) => void;
  scenario: AuditScenario; onScenarioChange: (value: AuditScenario) => void;
  motion: boolean; toggleMotion: () => void; reduced: boolean;
}) {
  const id = "audit-flow-" + useId().replace(/:/g, "");
  const [hovered, setHovered] = useState<AuditDimension>();
  const active = hovered ?? dimension;
  const state = object(data?.state), health = object(data?.health);
  const stages = rows(data?.stages), dimensions = rows(data?.dimensions);
  const ordered: (Row & { id: AuditDimension; name: string })[] = auditDimensions.map(dimension => ({ ...dimensions.find(item => item.id === dimension.id), ...dimension }));
  const scenarios: { name: string; id: AuditScenario; count: unknown }[] = [{ name: "卡片内容", id: "card", count: stages.find(item => item.id === "card")?.total },
    { name: "用户输入", id: "input", count: stages.find(item => item.id === "input")?.total },
    { name: "模型输出", id: "output", count: stages.find(item => item.id === "output")?.total }];
  const cardAvailable = data?.is_demo === true;
  const unknown = stages.find(item => item.id === "unknown")?.total;
  const status = !data ? "状态待读取" : health.credential_configured === false ? "待接入" : state.status === "running" ? "同步中" : state.status === "failed" ? "同步失败" : state.enabled === false ? "同步暂停" : Number(data.total) > 0 ? "已归集" : "待同步";
  return <ListPanel label="安全审计覆盖">
    <div className="audit-section-title"><h2>安全审计覆盖</h2><div className="audit-flow-controls"><Badge>只读审计</Badge><Button size="sm" variant="ghost" disabled={reduced} aria-pressed={motion} aria-label={reduced ? "系统已减少动态效果" : motion ? "暂停动效" : "开启动效"} onClick={toggleMotion}>{reduced ? "动效已关闭" : motion ? "暂停动效" : "开启动效"}</Button></div></div>
    <div className="audit-flow-container">
      <div className="audit-flow audit-flow-grouped" aria-label="接入来源、审核场景、安全审计与检测维度">
        <svg className="audit-flow-lines" viewBox="0 0 900 440" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="220" x2="900" y2="220"><stop stopColor="var(--primary)" stopOpacity="0.15" /><stop offset="55%" stopColor="var(--primary)" stopOpacity="0.65" /><stop offset="100%" stopColor="var(--chart-2)" stopOpacity="0.2" /></linearGradient></defs>
          {[120, 220, 320].map((y, index) => {
            const incoming = `M 130 220 C 160 220, 155 ${y}, 190 ${y}`;
            const outgoing = `M 290 ${y} C 340 ${y}, 340 220, 390 220`;
            return <g key={y} className={index === 0 ? "audit-flow-scenario-unavailable" : "audit-flow-scenario"}>
              {[incoming, outgoing].map((d, path) => <g key={path}><path d={d} className="audit-flow-band" stroke={index === 0 ? "var(--border)" : `url(#${id})`} strokeWidth="7" opacity=".24" fill="none" /><path d={d} className="audit-flow-base" stroke={index === 0 ? "var(--border)" : "var(--primary)"} strokeWidth="1.4" opacity={index === 0 ? .75 : .5} fill="none" />{index > 0 && <path d={d} className="audit-flow-pulse" pathLength="100" style={{ animationDelay: `${index * .45 + path * .3}s` }} />}</g>)}
            </g>;
          })}
          {[85, 155, 225, 295, 365].map((y, index) => {
            const d = `M 460 220 C 515 220, 515 ${y}, 590 ${y}`;
            const highlighted = active === "all" || active === auditDimensions[index].id;
            return <g key={y} className="audit-flow-dimension-path" data-active={highlighted} data-dimension={auditDimensions[index].id}><path d={d} className="audit-flow-band" stroke={`url(#${id})`} strokeWidth="8" opacity=".22" fill="none" /><path d={d} className="audit-flow-base audit-flow-branch" stroke="var(--primary)" opacity=".5" strokeWidth="1.2" fill="none" /><path d={d} className="audit-flow-pulse" pathLength="100" style={{ animationDelay: `${.9 + index * .3}s` }} /><circle cx="590" cy={y} r="3" fill="var(--primary)" opacity=".45" /></g>;
          })}
        </svg>
        <section className="audit-flow-provider" aria-label="检测来源"><span className="audit-eyebrow">接入来源</span><div className="audit-provider-node"><strong>阿里云</strong><span>AI 安全护栏</span><Badge>{health.credential_configured === false ? "待接入" : "检测日志"}</Badge></div></section>
        <section className="audit-flow-sources" aria-label="审核场景"><div className="audit-scenario-heading"><h3>审核场景</h3><button type="button" aria-label="全部审核场景" aria-pressed={scenario === "all"} onClick={() => onScenarioChange("all")}>全部</button></div>{scenarios.map((item, index) => <button type="button" key={item.id} className={`audit-source-node audit-source-node-${index}`} aria-label={`筛选${item.name}场景`} aria-pressed={scenario === item.id} onClick={() => onScenarioChange(item.id)}><div><span>{item.name}</span>{item.id === "card" && !cardAvailable ? <Badge>未接入</Badge> : <strong>{value(item.count)}<small> 次</small></strong>}</div></button>)}<span className="audit-scenario-unknown">未分类 {value(unknown)}</span></section>
        <div className="audit-flow-hub"><div className="audit-shield-orbit"><div className="audit-shield" aria-hidden="true" dangerouslySetInnerHTML={{ __html: shield }} /></div><strong>安全审计</strong><span>结果归集</span><Badge>{status}</Badge></div>
        <section className="audit-flow-dimensions" aria-label="防护维度请求与风险"><div className="audit-dimension-heading"><span>检测维度</span><span>请求</span><span>风险</span></div>{ordered.map((item, index) => <button type="button" className="audit-dimension-row" key={item.id} aria-label={`查看${item.name}检测结果`} aria-pressed={dimension === item.id} onClick={() => onDimensionChange(item.id)} onMouseEnter={() => setHovered(item.id)} onMouseLeave={() => setHovered(undefined)} onFocus={() => setHovered(item.id)} onBlur={() => setHovered(undefined)}><span className={`audit-dimension-mark audit-dimension-mark-${index}`} aria-hidden="true">{String(index + 1).padStart(2, "0")}</span><span>{item.name}</span><strong className={item.total == null ? "audit-unknown" : ""}>{value(item.total)}</strong><strong className={item.risk_count == null ? "audit-unknown" : Number(item.risk_count) > 0 ? "audit-risk-count" : ""}>{value(item.risk_count)}</strong></button>)}</section>
      </div>
    </div>
    <div className="audit-flow-legend" aria-hidden="true"><span>检测结果接入</span><i /><span>本地审计关联</span><i /><span>维度与风险分析</span></div>
  </ListPanel>;
}

function AuditDashboardCard({ data, dimension, onDimensionChange, scenario, motion }: { data?: Row; dimension: AuditDimension; onDimensionChange: (value: AuditDimension) => void; scenario: AuditScenario; motion: boolean }) {
  const unavailable = data?.scenario_available === false;
  const metricData = unavailable ? undefined : data;
  const trend = rows(data?.trend);
  const labels = rows(data?.top_labels).slice(0, 5);
  const highest = Math.max(...labels.map(item => Number(item.count)), 1);
  return <ListPanel label="审计数据看板">
    <div className="audit-section-title"><div className="audit-dashboard-heading"><h2>数据看板</h2>{scenario !== "all" && <Badge>{scenario === "input" ? "用户输入" : scenario === "output" ? "模型输出" : "卡片内容"}</Badge>}</div><SelectControl aria-label="检测分类" value={dimension} onValueChange={value => onDimensionChange(value as AuditDimension)}><option value="all">全部检测项</option>{auditDimensions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectControl></div>
    <section className="audit-metric-row" aria-label="已同步检测记录"><div><span>已同步检测记录</span><strong>{value(metricData?.total)}</strong></div><AuditSparkline items={trend} field="total" label="检测请求" color={seriesColor(1)} motion={motion} /></section>
    <section className="audit-metric-row" aria-label="检出风险"><div><span>检出风险</span><strong className={Number(data?.risk_count) > 0 ? "text-warning" : ""}>{value(metricData?.risk_count)}</strong><small>检出率 {percent(metricData?.risk_count, metricData?.total)}</small></div><AuditSparkline items={trend} field="risk_count" label="检出风险" color={seriesColor(1)} motion={motion} /></section>
    <section className="audit-ranking" aria-label="风险标签 TOP 5"><SectionTitle title="风险标签 TOP 5" />{labels.length ? <ol>{labels.map((item, index) => <li key={str(item.label)}><div className="audit-ranking-label"><span className="audit-ranking-position">{index + 1}</span><span title={str(item.label)}>{str(item.label)}</span><strong>{value(item.count)}<small> 次</small></strong></div><div className="audit-ranking-track"><div style={{ width: `${Number(item.count) / highest * 100}%`, background: seriesColor(index + 1) }} /></div></li>)}</ol> : <div className="audit-ranking-empty"><span className="audit-empty-bars" aria-hidden="true"><i /><i /><i /></span><p>{unavailable ? "卡片内容审核尚未接入" : Number(data?.total) > 0 && Number(data?.risk_count) === 0 ? "当前已同步范围未检出风险标签" : "暂无风险标签"}</p></div>}</section>
  </ListPanel>;
}

export function AuditOverview({ data, dimension = "all", onDimensionChange = () => {}, scenario = "all", onScenarioChange = () => {}, loading = false }: { data?: Row; dimension?: AuditDimension; onDimensionChange?: (value: AuditDimension) => void; scenario?: AuditScenario; onScenarioChange?: (value: AuditScenario) => void; loading?: boolean }) {
  const reduced = useReducedMotion();
  const [motionEnabled, setMotionEnabled] = useState(true);
  const motion = motionEnabled && !reduced;
  const state = object(data?.state), health = object(data?.health), association = object(data?.association);
  const task = state.enabled == null ? "调度状态未提供" : !state.enabled ? "自动同步已暂停" : health.scheduler_enabled ? "后台自动同步" : "等待调度就绪";
  return <div className="audit-overview" data-motion={motion ? "on" : "off"} aria-busy={loading}>
    <div className="audit-overview-main"><AuditFlow data={data} dimension={dimension} onDimensionChange={onDimensionChange} scenario={scenario} onScenarioChange={onScenarioChange} motion={motion} toggleMotion={() => setMotionEnabled(value => !value)} reduced={reduced} /><AuditDashboardCard key={dimension + ":" + scenario} data={data} dimension={dimension} onDimensionChange={onDimensionChange} scenario={scenario} motion={motion} /></div>
    <div className="audit-overview-bottom"><ListPanel label="服务容量"><SectionTitle title="服务容量" note="未接入" /><div className="audit-capacity"><div><span>当前 QPS</span><strong>—</strong></div><div><span>QPS 容量</span><strong>—</strong></div><div className="audit-capacity-placeholder" aria-hidden="true" /></div></ListPanel>
      <ListPanel label="日志同步状态"><SectionTitle title="日志同步状态" note={task} /><dl className="audit-sync-facts"><div><dt>最近成功同步</dt><dd>{at(state.last_success_at)}</dd></div><div><dt>历史同步至</dt><dd>{at(state.watermark)}</dd></div></dl><div className="audit-sync-footer"><RouteButton module="audit-settings">管理接入与同步</RouteButton></div></ListPanel></div>
    <div className="audit-association-strip"><span>业务关联率 <strong>{percent(data?.linked_count, data?.total)}</strong></span><span>卡片上下文 <strong>{value(association.card_context_count)}</strong></span><span>已关联对话 <strong>{value(association.conversation_count)}</strong></span><span>未关联日志 <strong>{value(data?.unlinked_count)}</strong></span><RouteButton module="conversation-audits">查看检测记录</RouteButton></div>
    <details className="audit-scope-details"><summary>统计口径</summary><div><p>仅统计近 30 天本地已同步记录，按检测请求去重。未同步日期留空，未完整同步的日期仅展示已获取的数据。</p><p>连线表示结果归集关系，不代表实时拦截已启用。— 表示覆盖计数未知；卡片上下文关联不代表卡片图文已审核。</p><p>同一请求可命中多个标签；横条按命中次数对比，以最高项为基准，不表示风险占比。</p></div></details>
  </div>;
}
