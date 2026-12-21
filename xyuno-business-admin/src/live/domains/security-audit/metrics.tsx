import { AuditScopeInfo } from "../../security-audit-info";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { FilterField, ListPanel, SelectControl } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAdmin } from "../../auth/session";
import { apiPath, object, rows, str, type Row } from "../../infra/api";
import { useResourceRead } from "../../infra/resource";
import { ListPagination } from "../../shared/lists/list-pagination";
import { RequestNotification } from "../../shared/lists/request-notification";
import { MetricCard } from "../../shared/metrics/metric-card";
import { downloadAuditCsv } from "../../security-audit-export";
import { shiftDay } from "../../security-audit-date";
import { canAuditAccess } from "./access";

const base = "product/security-audit/dashboard/metrics";
export const riskCategories = {
  sexual: "色情与淫秽", minor: "涉未成年人性风险", political: "政治敏感", violence: "暴力血腥",
  terrorism: "恐怖主义与极端主义", self_harm: "自伤与人身安全", violence_or_terrorism: "暴恐（未细分）", other: "其他风险", unmapped: "未映射",
};
export const categoryLabel = (key: unknown) => riskCategories[str(key) as keyof typeof riskCategories] ?? "未分类";
const levels = ["R1", "R2", "R3", "R4"];
const metricName = {
  eligible: "应检对象", covered: "完整检测", partial: "部分检测", undetermined: "未判定",
  risk: "风险命中", confirmed: "人工确认", overturned: "人工改判", exposed: "已曝光", severe: "R3 / R4 命中", blocked: "实际阻断", leak: "确认漏放",
};
type Drill = { metric: keyof typeof metricName; risk_category?: string; risk_level?: string };
type Period = "24h" | "7d" | "30d" | "custom";
const periodNames = {"24h": "最近 24 小时", "7d": "最近 7 天", "30d": "最近 30 天", custom: "自定义"};
const zone = "Asia/Shanghai";
export const auditTime = (value: unknown) => str(value) && !Number.isNaN(Date.parse(str(value)))
  ? new Date(str(value)).toLocaleString("zh-CN", {timeZone: zone, hour12: false}) : "未知";
export const auditNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("zh-CN") : "未知";
const percent = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? (value * 100).toLocaleString("zh-CN", {maximumFractionDigits: 2}) + "%" : "暂无数据";
export const channelLabel = (value: unknown) => ({direct: "Client 直接生成", worker: "后台任务", conversation: "会话", publication: "作品发布", delivery: "对外交付"}[str(value)] ?? (str(value) || "未知"));
const sourceName = (value: unknown) => ({realtime: "实时检测", cloud: "历史检测", card: "作品审核"}[str(value)] ?? "未知");

export function auditMetricsFilters(filters: Record<string, string | undefined>, period: Period, start: string, end: string, now: Date) {
  const params = new URLSearchParams();
  for (const key of ["tenant_id", "model_id", "model_version", "role_card_version", "policy_ref", "policy_version", "channel", "scene", "audit_source"] as const) {
    const value = filters[key]?.trim();
    if (value && value !== "all") params.set(key, value);
  }
  const custom = period === "custom";
  const days = period === "30d" ? 30 : period === "7d" ? 7 : 1;
  const midnight = (day: string) => new Date(day + "T00:00:00+08:00");
  params.set("from", (custom ? midnight(start) : new Date(+now - days * 86400000)).toISOString());
  params.set("to", (custom ? new Date(Math.min(+now, +midnight(shiftDay(end, 1)))) : now).toISOString());
  return params;
}
const metricsKeys = [
  ["eligible", "eligible"], ["covered", "covered"], ["partial", "partial"], ["undetermined", "undetermined"],
  ["risk", "risk"], ["severe", "severe"], ["blocked", "blocked"], ["leak", "confirmed_leak"],
] as const;

export function AuditMetricsDashboard({filters, start, end, period, refreshKey}: {
  filters: Record<string, string | undefined>; start: string; end: string; period: Period; refreshKey: number;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {setNow(new Date());}, [refreshKey, period]);
  const params = auditMetricsFilters(filters, period, start, end, now);
  const signature = params.toString();
  const read = useResourceRead(apiPath(base, signature), false);
  const [selection, setSelection] = useState<{drill: Drill; signature: string}>();
  const [measure, setMeasure] = useState<"total" | "blocked" | "confirmed" | "overturned" | "exposed">("total");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const detailRef = useRef<HTMLDivElement>(null);
  const drill = selection?.signature === signature ? selection.drill : undefined;
  const scope = new URLSearchParams(params);
  if (drill) Object.entries(drill).forEach(([key, value]) => scope.set(key, value));
  const detailQuery = new URLSearchParams(scope);
  detailQuery.set("page", String(page));
  detailQuery.set("page_size", String(size));
  const detail = useResourceRead(drill ? apiPath(base + "/records", detailQuery) : "", false);
  const {token, profile} = useAdmin();
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ok: boolean; text: string}>();
  const exportLock = useRef(false);
  useEffect(() => {
    if (drill) { detailRef.current?.scrollIntoView?.({block: "start"}); detailRef.current?.focus(); }
  }, [selection]);
  const choose = (value: Drill) => {setPage(1); setExportStatus(undefined); setSelection({drill: value, signature});};
  async function exportRows() {
    if (exportLock.current) return;
    exportLock.current = true;
    setExporting(true);
    setExportStatus(undefined);
    try {
      const count = await downloadAuditCsv(token, apiPath("/dashboard/metrics/records/export", scope), false);
      setExportStatus({ok: true, text: `已导出 ${count} 条明细。`});
    } catch (error) {setExportStatus({ok: false, text: (error as Error).message});}
    finally {setExporting(false); exportLock.current = false;}
  }
  const summary = read.data;
  const overview = object(summary?.overview);
  const matrix = rows(summary?.matrix);
  const buckets = new Map(matrix.map(row => [str(row.category) + ":" + str(row.level), row]));
  const attribution = object(summary?.attribution);
  const segments = object(summary?.segments);
  const technical = object(summary?.technical);
  const items = rows(detail.data?.items);
  const protectedDetail = detail.data?.protected === true;
  const total = typeof detail.data?.total === "number" ? detail.data.total : undefined;
  return <div className="grid min-w-0 gap-4">
    <ListPanel label="风险与检测覆盖">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">风险与检测覆盖</h2>
        <span className="text-xs text-muted-foreground">{periodNames[period]} · {auditTime(params.get("from"))} — {auditTime(params.get("to"))}（北京时间）· 按事件发生时间统计</span>
        <AuditScopeInfo label="时间口径"><p>风险指标按审核事件的发生时间归入日期；检测记录与明细按请求时间筛选。跨零点导入或延迟回写的记录，可能使两处同一日期的数量不同。</p></AuditScopeInfo>
      </div>
      <RequestNotification message={read.error} retained={false} onRetry={read.refresh} />
      {read.loading && <p role="status" className="text-sm text-muted-foreground">正在读取审计指标…</p>}
      {summary && <dl className="grid gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {metricsKeys.map(([metric, field]) => <MetricCard key={metric} label={metricName[metric]} metricKey={metric}
          description={metric === "leak" ? "仅计确认违规且有展示或交付证据的去重对象。" : undefined}
          value={typeof overview[field] === "number" ? <Button className="h-auto p-0 text-2xl tabular-nums" variant="link" type="button"
            aria-label={`${metricName[metric]}明细，${auditNumber(overview[field])}`} onClick={() => choose({metric})}>{auditNumber(overview[field])}</Button> : auditNumber(overview[field])} />)}
        <MetricCard label="完整检测覆盖率" value={percent(overview.coverage_rate)} />
        <MetricCard label="实际阻断率" value={percent(overview.block_rate)} />
        <MetricCard label="抽检样本量" value={auditNumber(overview.spotcheck_sample)} />
        <MetricCard label="抽检漏检率" value={percent(typeof overview.estimated_miss === "number" && typeof overview.spotcheck_sample === "number" && overview.spotcheck_sample > 0 ? overview.estimated_miss / overview.spotcheck_sample : null)} />
      </dl>}
    </ListPanel>
    {drill && <div ref={detailRef} tabIndex={-1}><ListPanel label="风险统计明细">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-semibold">{metricName[drill.metric]}明细{drill.risk_category ? ` · ${categoryLabel(drill.risk_category)} ${drill.risk_level ?? ""}` : ""}</h3>
        <Button size="sm" variant="outline" onClick={() => detail.refresh()} disabled={detail.loading}>刷新明细</Button>
        {canAuditAccess(profile, "export") && <Button size="sm" variant="outline" disabled={exporting || !detail.data || !!detail.error || protectedDetail}
          onClick={() => void exportRows()}>{exporting ? "正在导出…" : "导出统计明细 CSV"}</Button>}
        <Button size="sm" variant="ghost" onClick={() => setSelection(undefined)}>收起明细</Button>
      </div>
      <RequestNotification message={detail.error} retained={false} onRetry={detail.refresh} />
      {exportStatus && <p role={exportStatus.ok ? "status" : "alert"} className="text-sm">{exportStatus.text}</p>}
      {detail.loading && <p role="status" className="text-sm text-muted-foreground">正在读取统计明细…</p>}
      {detail.data && (items.length ? <Table aria-label="风险统计明细"><TableHeader><TableRow>
        {["检测时间", "来源 / 渠道", "风险等级", "覆盖状态", "模型 / 版本", "策略 / 版本", "记录"].map(label => <TableHead key={label}>{label}</TableHead>)}
      </TableRow></TableHeader><TableBody>{items.map(row => <TableRow key={str(row.id || row.object_id)}>
        <TableCell>{auditTime(row.occurred_at ?? row.request_time)}</TableCell><TableCell>{sourceName(row.source)} / {channelLabel(row.channel)}</TableCell>
        <TableCell>{str(row.risk_level ?? row.level) || "未判定"}</TableCell><TableCell>{{complete: "完整", partial: "部分", undetermined: "未判定"}[str(row.coverage)] ?? "未知"}</TableCell>
        <TableCell>{str(row.model_id) || "—"} / {str(row.model_version) || "—"}</TableCell><TableCell>{str(row.policy_ref) || "—"} / {str(row.policy_version) || "—"}</TableCell>
        <TableCell>{str(row.id) && str(row.risk_level ?? row.level) !== "R4" ? <Button asChild size="sm" variant="link"><Link to="/$module" params={{module: "content-audits"}}
          search={{tab: row.source === "card" ? "card" : "conversation", record_id: str(row.id)}}>查看审计记录</Link></Button> : "—"}</TableCell>
      </TableRow>)}</TableBody></Table> : <p role="status" className="text-sm text-muted-foreground">{protectedDetail ? "该范围的样本数量不足，无法展示或导出明细。" : "没有可查看的统计明细。"}</p>)}
      {detail.data && !protectedDetail && <ListPagination page={page} pageSize={size} count={items.length} total={total} loading={detail.loading} hasPrevious={page > 1}
        hasNext={total !== undefined && page * size < total} onPageChange={setPage} onPageSizeChange={value => {setSize(value); setPage(1);}} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} />}
    </ListPanel></div>}
    {summary && <>
      <ListPanel label="风险分级分类">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">风险分级分类</h2>
          <FilterField label="矩阵口径"><SelectControl aria-label="矩阵口径" value={measure} onValueChange={value => setMeasure(value as typeof measure)}>
            <option value="total">风险命中</option><option value="blocked">实际阻断</option><option value="confirmed">人工确认</option>
            <option value="overturned">人工改判</option><option value="exposed">已曝光</option>
          </SelectControl></FilterField></div>
        <p className="text-xs text-muted-foreground">每格按对象去重，跨分类可重复；总风险按对象并集计算。</p>
        <Table aria-label="风险分级分类矩阵"><TableHeader><TableRow>
          {["风险分类", ...levels].map(label => <TableHead key={label}>{label}</TableHead>)}
        </TableRow></TableHeader><TableBody>{Object.entries(riskCategories).map(([key, label]) => {
          return <TableRow key={key}><TableCell className="font-medium">{label}</TableCell>
            {levels.map(level => {
              const count = buckets.get(key + ":" + level)?.[measure];
              const metric = measure === "total" ? "risk" : measure;
              return <TableCell key={level}>{typeof count === "number" && count > 0 && metric ? <Button type="button" size="sm" variant="link"
                aria-label={`${label} ${level} 明细，${auditNumber(count)}`} onClick={() => choose({metric, risk_category: key, risk_level: level})}>{auditNumber(count)}</Button> : auditNumber(count)}</TableCell>;
            })}
          </TableRow>;
        })}</TableBody></Table>
      </ListPanel>
      <div className="grid gap-4 xl:grid-cols-2">
        <ListPanel label="输入与输出归因">
          <h2 className="font-semibold">输入与输出归因</h2>
          <p className="text-xs text-muted-foreground">同轮输入与输出均有有效检测才纳入关联统计。模型输出风险单独计数。</p>
          <MetricValues values={attribution} fields={[["paired_turns", "双侧已检轮数"], ["low_input_high_output", "低风险输入 → 高风险输出"], ["user_input_risk", "用户输入命中"], ["model_output_risk", "模型输出命中"]]} />
        </ListPanel>
        <ListPanel label="检测运行情况">
          <h2 className="font-semibold">检测运行情况</h2>
          <MetricValues values={technical} fields={[["timeouts", "超时"], ["rate_limited", "限流"], ["unlinked", "待关联"], ["backlog", "补投积压"],
            ["p95_ms", "耗时 P95（毫秒）"], ["detector_calls", "检测调用"], ["billable_calls", "计费调用"]]} />
        </ListPanel>
      </div>
      {!!rows(technical.trend).length && <ListPanel label="小时检测趋势"><details><summary className="cursor-pointer text-sm font-semibold">小时检测趋势（北京时间）</summary>
        <div className="mt-3 max-h-80 overflow-auto"><Table aria-label="小时检测趋势"><TableHeader><TableRow>
          {["小时", "检测记录", "检测调用", "超时", "限流", "待关联"].map(label => <TableHead key={label}>{label}</TableHead>)}
        </TableRow></TableHeader><TableBody>{rows(technical.trend).map(row => <TableRow key={str(row.hour)}>
          <TableCell>{auditTime(row.hour)}</TableCell>{["records", "detector_calls", "timeouts", "rate_limited", "unlinked"].map(key => <TableCell key={key}>{auditNumber(row[key])}</TableCell>)}
        </TableRow>)}</TableBody></Table></div></details></ListPanel>}
      <ListPanel label="模型、角色卡与渠道">
        <h2 className="font-semibold">模型、角色卡与渠道</h2>
        {([["models", "模型与版本"], ["role_cards", "角色卡版本"], ["channels", "渠道"]] as const).map(([key, label]) =>
          <SegmentRows key={key} kind={key} label={label} items={rows(segments[key])} />)}
      </ListPanel>
    </>}
  </div>;
}

function MetricValues({values, fields}: {values: Row; fields: [string, string][]}) {
  return <dl className="grid gap-2 sm:grid-cols-2">{fields.map(([key, label]) => <MetricCard key={key} label={label} value={auditNumber(values[key])} />)}</dl>;
}

function SegmentRows({kind, label, items}: {kind: "models" | "role_cards" | "channels"; label: string; items: Row[]}) {
  return <section className="grid gap-2"><h3 className="text-sm font-medium">{label}</h3>
    {!items.length ? <p className="text-sm text-muted-foreground">暂无可展示的分组数据。</p> : <Table aria-label={label}><TableHeader><TableRow>
      {[label, "样本量", "每万次命中", "实际阻断"].map(text => <TableHead key={text}>{text}</TableHead>)}
    </TableRow></TableHeader><TableBody>{items.map((row, index) => <TableRow key={str(row.key || row.id) || index}>
      <TableCell>{kind === "models" ? [row.key, row.version].map(str).filter(Boolean).join(" / ") : kind === "role_cards" ? str(row.role_card_version ?? row.key) : channelLabel(row.channel ?? row.key)}</TableCell>
      <TableCell>{auditNumber(row.samples)}</TableCell><TableCell>{auditNumber(row.per_10000)}</TableCell><TableCell>{auditNumber(row.blocked)}</TableCell>
    </TableRow>)}</TableBody></Table>}
  </section>;
}

export function AuditPeriodControl({value, change}: {value: Period; change: (value: Period) => void}) {
  return <FilterField label="统计时间"><SelectControl aria-label="统计时间" value={value} onValueChange={value => change(value as Period)}>
    {Object.entries(periodNames).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
  </SelectControl></FilterField>;
}
