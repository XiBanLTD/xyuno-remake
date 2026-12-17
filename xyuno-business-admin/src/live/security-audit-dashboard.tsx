import type { BadgeTone } from '@xinyuzhou/admin-ui';
import { useEffect, useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ListPanel, SelectControl } from "@xinyuzhou/admin-ui";
import { Badge } from "@/components/shared/ui";
import { Badge as StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { object, rows, str, type Row } from "./infra/api";
import { chartAxis, chartGrid, chartTooltipStyle, seriesColor } from "./shared/charts/chart-style";
import { SecurityAuditLocalHealth } from "./security-audit-local-health";
import { SecurityAuditSyncHealth } from "./security-audit-sync-health";
import { AuditScopeInfo } from "./security-audit-info";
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

function periodLabel(data?: Row) {
  const period = object(data?.period);
  if (!period.start_at || !period.end_at) return "所选时段";
  const date = (raw: unknown) => new Date(str(raw)).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric" });
  return `${date(period.start_at)} — ${date(new Date(new Date(str(period.end_at)).getTime() - 1).toISOString())}`;
}
function syncStatus(data?: Row): { label: string; tone: BadgeTone } {
  if (object(data?.data_source).kind === 'local_rehearsal') return { label: '归集完成', tone: 'neutral' };
  const state = object(data?.state), health = object(data?.health);
  if (!data) return { label: "状态待读取", tone: "neutral" };
  if (state.status === "running") return { label: "同步中", tone: "info" };
  if (state.status === "failed" || state.last_error) return { label: "同步失败", tone: "danger" };
  if (health.credential_configured === false) return { label: "待接入", tone: "neutral" };
  if (state.enabled == null) return { label: "状态待读取", tone: "neutral" };
  if (state.enabled === false) return { label: "同步暂停", tone: "neutral" };
  if (health.scheduler_enabled === false) return { label: "等待调度", tone: "warning" };
  if (health.status === "catching_up" || state.window_start) return { label: "历史追赶中", tone: "warning" };
  if (state.last_success_at) return { label: "同步正常", tone: "success" };
  return { label: "等待同步", tone: "warning" };
}
function SyncBadge({ data }: { data?: Row }) {
  const status = syncStatus(data);
  return <StatusBadge tone={status.tone} className="audit-sync-status">{status.label}</StatusBadge>;
}

/** No zero filling: unobserved days remain null all the way into Recharts. */
export function AuditSparkline({ items, field, label, color, motion = true, period = "所选时段" }: { items: Row[]; field: string; label: string; color: string; motion?: boolean; period?: string }) {
  const id = "audit-spark-" + useId().replace(/:/g, "");
  const available = items.some(item => item[field] != null && (item.observed === true || item.complete === true));
  return <div className="audit-sparkline" aria-label={`${label} · ${period}趋势`}>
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

function AuditFlow({ data, dimension, motion, toggleMotion, reduced, linked = false }: { linked?: boolean;
  data?: Row; dimension: AuditDimension;
  motion: boolean; toggleMotion: () => void; reduced: boolean;
}) {
  const id = "audit-flow-" + useId().replace(/:/g, "");
  const active = dimension;
  const health = object(data?.health);
  const stages = rows(data?.stages), dimensions = rows(data?.dimensions);
  const ordered: (Row & { id: AuditDimension; name: string })[] = auditDimensions.map(dimension => ({ ...dimensions.find(item => item.id === dimension.id), ...dimension }));
  const scenarios: { name: string; id: AuditScenario; count: unknown }[] = [{ name: "卡片发布审核", id: "card", count: stages.find(item => item.id === "card")?.total },
    { name: "用户输入", id: "input", count: stages.find(item => item.id === "input")?.total },
    { name: "模型输出", id: "output", count: stages.find(item => item.id === "output")?.total }];
  const cardStage = stages.find(item => item.id === "card");
  const cardAvailable = cardStage?.available === true || cardStage?.total != null;

  return <ListPanel label="安全审计覆盖">
    <div className="audit-section-title"><h2>安全审计覆盖</h2><div className="audit-flow-controls"><Button size="sm" variant="ghost" disabled={reduced} aria-pressed={motion} aria-label={reduced ? "系统已减少动态效果" : motion ? "暂停动效" : "开启动效"} onClick={toggleMotion}>{reduced ? "动效已关闭" : motion ? "暂停动效" : "开启动效"}</Button></div></div>
    <div className="audit-flow-container">
      <div className="audit-flow audit-flow-grouped" aria-label="接入来源、审核场景、安全审计与检测维度">
        <svg className="audit-flow-lines" viewBox="0 0 900 440" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="220" x2="900" y2="220"><stop stopColor="var(--primary)" stopOpacity="0.15" /><stop offset="55%" stopColor="var(--primary)" stopOpacity="0.65" /><stop offset="100%" stopColor="var(--chart-2)" stopOpacity="0.2" /></linearGradient></defs>
          {[120, 220, 320].map((y, index) => {
            const hasRecords = Number(scenarios[index].count) > 0;
            const sourceY = index === 0 ? 120 : 270;
            const incoming = `M 130 ${sourceY} C 160 ${sourceY}, 155 ${y}, 190 ${y}`;
            const outgoing = `M 290 ${y} C 340 ${y}, 340 220, 390 220`;
            return <g key={y} data-scenario={scenarios[index].id} className={hasRecords ? "audit-flow-scenario" : "audit-flow-scenario-unavailable"}>
              {[incoming, outgoing].map((d, path) => <g key={path}><path d={d} className="audit-flow-band" stroke={!hasRecords ? "var(--border)" : `url(#${id})`} strokeWidth="7" opacity=".24" fill="none" /><path d={d} className="audit-flow-base" stroke={!hasRecords ? "var(--border)" : "var(--primary)"} strokeWidth="1.4" opacity={!hasRecords ? .75 : .5} fill="none" />{hasRecords && <path d={d} className="audit-flow-pulse" pathLength="100" style={{ animationDelay: `${index * .45 + path * .3}s` }} />}</g>)}
            </g>;
          })}
          {[85, 155, 225, 295, 365].map((y, index) => {
            const d = `M 460 220 C 515 220, 515 ${y}, 590 ${y}`;
            const highlighted = active === "all" || active === auditDimensions[index].id;
            return <g key={y} className="audit-flow-dimension-path" data-active={highlighted} data-dimension={auditDimensions[index].id}><path d={d} className="audit-flow-band" stroke={`url(#${id})`} strokeWidth="8" opacity=".22" fill="none" /><path d={d} className="audit-flow-base audit-flow-branch" stroke="var(--primary)" opacity=".5" strokeWidth="1.2" fill="none" /><path d={d} className="audit-flow-pulse" pathLength="100" style={{ animationDelay: `${.9 + index * .3}s` }} /><circle cx="590" cy={y} r="3" fill="var(--primary)" opacity=".45" /></g>;
          })}
        </svg>
        <section className="audit-flow-provider" aria-label="检测来源"><span className="audit-eyebrow">接入来源</span><div className="audit-provider-node audit-provider-local"><strong>业务审核</strong><span>卡片发布申请</span><Badge tone="neutral">审核记录</Badge></div><div className="audit-provider-node audit-provider-cloud"><strong>{linked ? "检测记录" : "阿里云"}</strong><span>{linked ? "实时与历史检测" : "AI 安全护栏"}</span><Badge tone="neutral">{linked ? "所选范围" : health.credential_configured === false ? "待接入" : "检测日志"}</Badge></div></section>
        <section className="audit-flow-sources" aria-label="审核场景"><div className="audit-scenario-heading"><h3>审核场景</h3></div>{scenarios.map((item, index) => <div key={item.id} className={`audit-source-node audit-source-node-${index}`}><div><span>{item.name}</span>{item.id === "card" && !cardAvailable ? <Badge tone="neutral">未接入</Badge> : <strong>{value(item.count)}<small> 次</small></strong>}</div></div>)}</section>
        <div className="audit-flow-hub"><div className="audit-shield-orbit"><div className="audit-shield" aria-hidden="true" dangerouslySetInnerHTML={{ __html: shield }} /></div><strong>安全审计</strong><span>结果归集</span>{linked ? <StatusBadge tone="neutral">{data?.total == null ? "统计待读取" : `已读取 ${value(data.total)} 次`}</StatusBadge> : <SyncBadge data={data} />}</div>
        <section className="audit-flow-dimensions" aria-label="防护维度请求与风险"><div className="audit-dimension-heading"><span>检测维度</span><span>请求</span><span>风险</span></div>{ordered.map((item, index) => <div className="audit-dimension-row" key={item.id}><span className={`audit-dimension-mark audit-dimension-mark-${index}`} aria-hidden="true">{String(index + 1).padStart(2, "0")}</span><span>{item.name}</span><strong className={item.total == null ? "audit-unknown" : ""}>{value(item.total)}</strong><strong className={item.risk_count == null ? "audit-unknown" : Number(item.risk_count) > 0 ? "audit-risk-count" : ""}>{value(item.risk_count)}</strong></div>)}</section>
      </div>
    </div>
    <div className="audit-flow-legend" aria-hidden="true"><span>发布审核与云检测分源归集</span><i /><span>业务审计关联</span><i /><span>维度与风险分析</span></div>
  </ListPanel>;
}

function AuditDashboardCard({ data, dimension, onDimensionChange, scenario, onScenarioChange, motion, onMetric }: { data?: Row; dimension: AuditDimension; onDimensionChange: (value: AuditDimension) => void; scenario: AuditScenario; onScenarioChange: (value: AuditScenario) => void; motion: boolean; onMetric?: (metric: "total" | "risk", category?: string) => void }) {
  const unavailable = data?.scenario_available === false;
  const metricData = unavailable ? undefined : scenario === "card" ? { ...data, risk_count: null } : data;
  const trend = rows(data?.trend).map(row => scenario === "card" ? { ...row, risk_count: null } : row);
  const labels = rows(data?.top_labels).slice(0, 5);
  const highest = Math.max(...labels.map(item => Number(item.count)), 1);
  return <ListPanel label="审计数据看板">
    <div className="audit-section-title"><div className="audit-dashboard-heading"><h2>数据看板</h2><AuditScopeInfo><p>所选时段（{periodLabel(data)}）按来源分别统计；{onMetric ? "检出风险包含实时 R1–R4 与历史高、中、低风险；检测命中、实际拦截与人工复核分别展示" : "默认风险指标仅含云检测"}，发布审核按审核申请去重。未同步日期留空，未完整同步的日期仅展示已获取的数据。</p><p>连线表示结果归集关系，不代表实时拦截已启用。— 表示覆盖计数未知；卡片上下文关联不代表卡片图文已审核。</p><p>未分类表示日志缺少可确认的审核场景，不计入输入、输出或卡片场景。同一请求可命中多个标签；横条按命中次数对比，以最高项为基准，不表示风险占比。</p></AuditScopeInfo></div><div className="audit-dashboard-filters"><SelectControl aria-label="审核场景" value={scenario} onValueChange={value => { const selected = value as AuditScenario; if (selected === "card" && !onMetric) onDimensionChange("all"); onScenarioChange(selected); }}><option value="all">全部场景</option><option value="input">用户输入</option><option value="output">模型输出</option><option value="card">卡片发布审核</option></SelectControl><SelectControl aria-label="检测分类" value={dimension} disabled={scenario === "card"} onValueChange={value => onDimensionChange(value as AuditDimension)}><option value="all">全部检测项</option>{auditDimensions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectControl></div></div>
    {scenario === "card" && <p className="text-sm text-muted-foreground">卡片发布审核申请，按申请时间统计；审核状态见卡片审计。风险指标不适用。</p>}
    <section className="audit-metric-row" aria-label={scenario === "card" ? "发布审核申请" : "已同步检测记录"}><div><span>{scenario === "card" ? "发布审核申请" : "已同步检测记录"}</span>{onMetric ? <Button variant="link" className="h-auto px-0 underline underline-offset-4" onClick={()=>onMetric("total")} aria-label="查看总检测明细"><strong>{value(metricData?.total)}</strong></Button> : <strong>{value(metricData?.total)}</strong>}</div><AuditSparkline items={trend} field="total" label="检测请求" color={seriesColor(1)} motion={motion} period={periodLabel(data)} /></section>
    <section className="audit-metric-row" aria-label="检出风险"><div><span>检出风险</span>{onMetric ? <Button variant="link" disabled={scenario === "card"} className="h-auto px-0 underline underline-offset-4" onClick={()=>onMetric("risk")} aria-label="查看检出风险明细"><strong>{value(metricData?.risk_count)}</strong></Button> : <strong className={Number(data?.risk_count) > 0 ? "text-warning" : ""}>{value(metricData?.risk_count)}</strong>}<small>检出率 {percent(metricData?.risk_count, metricData?.total)}</small></div><AuditSparkline items={trend} field="risk_count" label="检出风险" color={seriesColor(1)} motion={motion} period={periodLabel(data)} /></section>
    {onMetric && scenario !== "card" && <p className="text-sm text-muted-foreground" aria-label="检测技术状态">技术已确认 {value(data?.technical_confirmed_count)} · 技术失败 {value(data?.technical_failed_count)} · 技术未判定 {value(data?.technical_unknown_count)} · 去重用户 {value(data?.unique_user_count)}</p>}

    <section className="audit-ranking" aria-label="风险标签 TOP 5"><SectionTitle title="风险标签 TOP 5" />{labels.length ? <ol>{labels.map((item, index) => <li key={str(item.label)}><div className="audit-ranking-label"><span className="audit-ranking-position">{index + 1}</span><span title={str(item.label)}>{str(item.label)}</span><strong>{value(item.count)}<small> 次</small></strong></div><div className="audit-ranking-track"><div style={{ width: `${Number(item.count) / highest * 100}%`, background: seriesColor(index + 1) }} /></div></li>)}</ol> : <div className="audit-ranking-empty"><span className="audit-empty-bars" aria-hidden="true"><i /><i /><i /></span><p>{scenario === "card" ? "发布审核记录没有云端风险标签" : unavailable ? "卡片内容审核尚未接入" : Number(data?.total) > 0 && Number(data?.risk_count) === 0 ? "当前已同步范围未检出风险标签" : "暂无风险标签"}</p></div>}</section>
  </ListPanel>;
}

function AuditCapacity({ data, motion }: { data?: Row; motion: boolean }) {
  const capacity = object(data?.capacity), trend = rows(data?.qps_trend);
  const available = trend.some(item => item.qps != null || item.qps_limit != null);
  return <ListPanel label="服务容量"><div className="audit-section-title"><h2>服务容量</h2><Badge tone="neutral">{available ? "已接入" : "未接入"}</Badge></div>
    <div className="audit-capacity"><div><span>当前 QPS</span><strong>{value(capacity.current_qps)}</strong></div><div><span>QPS 容量</span><strong>{value(capacity.qps_limit)}</strong></div></div>
    <div className="audit-capacity-trend" aria-label={`QPS 与容量 · ${periodLabel(data)}趋势`}>
      {available ? <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 420, height: 140 }}><AreaChart data={trend} margin={{ top: 10, right: 8, bottom: 0, left: 0 }} accessibilityLayer><CartesianGrid {...chartGrid} vertical={false} /><XAxis dataKey="date" tickFormatter={raw => str(raw).slice(5)} {...chartAxis} minTickGap={36} /><YAxis width={32} {...chartAxis} /><Tooltip isAnimationActive={false} contentStyle={chartTooltipStyle} formatter={(raw, name) => [value(raw) + " QPS", name]} /><Area type="linear" dataKey="qps_limit" name="QPS 容量" stroke={seriesColor(2)} strokeDasharray="4 4" fill="transparent" connectNulls={false} isAnimationActive={motion} /><Area type="linear" dataKey="qps" name="当前 QPS" stroke={seriesColor(0)} fill={seriesColor(0)} fillOpacity={0.1} connectNulls={false} isAnimationActive={motion} /></AreaChart></ResponsiveContainer> : <div className="audit-capacity-empty"><strong>暂无 QPS 监测数据</strong><span>接入服务监测后展示请求速率与容量趋势</span></div>}
    </div><div className="audit-capacity-legend"><span><i style={{ borderColor: seriesColor(0) }} />当前 QPS</span><span><i style={{ borderColor: seriesColor(2) }} />QPS 容量</span><small>{periodLabel(data)}</small></div>
  </ListPanel>;
}

function AuditLocalRecords({ data }: { data: Row }) {
  const dataset = object(data.dataset);
  const sources = [{ name: "历史记录", count: dataset.historical_count }, { name: "脱敏模拟", count: dataset.synthetic_count }, { name: "其他来源", count: dataset.other_count }];
  const daily = rows(dataset.daily);
  const peak = daily.reduce((highest, item) => Math.max(highest, Number(item.historical_count) + Number(item.synthetic_count) + Number(item.other_count)), 0);
  return <ListPanel label="本地记录概况">
    <div className="audit-section-title"><h2>本地记录概况</h2><Badge tone="neutral">独立本地库</Badge></div>
    <div className="audit-capacity"><div><span>所选时段记录（条）</span><strong>{value(dataset.total)}</strong></div><div><span>峰值日记录（条 / 日）</span><strong>{dataset.total == null ? "—" : value(peak)}</strong></div></div>
    <section className="audit-local-sources" aria-label="记录来源构成">
      <div className="audit-section-title"><h3>记录来源构成</h3><span>{periodLabel(data)}</span></div>
      <div className="audit-local-source-track" aria-hidden="true">{sources.map((source, index) => Number(source.count) > 0 && <span key={source.name} style={{ flexGrow: Number(source.count), background: seriesColor(index) }} />)}</div>
      <dl>{sources.map((source, index) => <div key={source.name}><dt><i style={{ background: seriesColor(index) }} />{source.name}</dt><dd>{value(source.count)} 条<span>{percent(source.count, dataset.total)}</span></dd></div>)}</dl>
    </section>
  </ListPanel>;
}

export function AuditOverview({ data, dimension = "all", onDimensionChange = () => {}, scenario = "all", onScenarioChange = () => {}, loading = false, onMetric }: { onMetric?: (metric: "total" | "risk", category?: string) => void; data?: Row; dimension?: AuditDimension; onDimensionChange?: (value: AuditDimension) => void; scenario?: AuditScenario; onScenarioChange?: (value: AuditScenario) => void; loading?: boolean }) {
  const reduced = useReducedMotion();
  const [motionEnabled, setMotionEnabled] = useState(true);
  const motion = motionEnabled && !reduced;
  const state = object(data?.state);
  const local = object(data?.data_source).kind === "local_rehearsal";
  const dataset = object(data?.dataset);
  return <div className="audit-overview" data-motion={motion ? "on" : "off"} aria-busy={loading}>
    <div className="audit-overview-main"><AuditFlow linked={!!onMetric} data={data} dimension={dimension} motion={motion} toggleMotion={() => setMotionEnabled(value => !value)} reduced={reduced} /><AuditDashboardCard key={dimension + ":" + scenario} data={data} dimension={dimension} onDimensionChange={onDimensionChange} scenario={scenario} onScenarioChange={onScenarioChange} motion={motion} onMetric={onMetric} /></div>
    <div className="audit-overview-bottom">{local ? <AuditLocalRecords data={data!} /> : <AuditCapacity data={data} motion={motion} />}
      <ListPanel label={local ? "本地记录归集状态" : "日志同步状态"}><div className="audit-section-title"><h2>{local ? "本地记录归集状态" : "日志同步状态"}</h2><div className="flex flex-wrap items-center gap-2"><SyncBadge data={data} /><RouteButton module="audit-settings">{local ? "查看归集设置" : "管理接入与同步"}</RouteButton></div></div><div className="audit-sync-trend">{local ? <SecurityAuditLocalHealth items={rows(dataset.daily)} period={periodLabel(data)} /> : <SecurityAuditSyncHealth items={rows(data?.sync_trend)} />}</div><dl className="audit-sync-facts"><div><dt>{local ? "最早记录时间" : "最近成功同步"}</dt><dd>{at(local ? dataset.observed_start : state.last_success_at)}</dd></div><div><dt>{local ? "最新记录时间" : "数据同步至"}</dt><dd>{at(local ? dataset.observed_end : state.watermark)}</dd></div></dl></ListPanel></div>
  </div>;
}
