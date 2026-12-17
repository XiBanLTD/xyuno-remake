import "./statistics-summary.css";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { metricColor } from "../../shared/charts/chart-style";
import { ReportTable } from "../../shared/lists/report-table";
import { sortReport,useReportSort } from "../../shared/lists/report-sort";
import { MetricLabel, MetricHelp } from "../../shared/metrics/metric-help";
import { useState, type ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { object, rows, str, type Row } from "../../infra/api";
import { channelName, credits } from "../billing/billing-display";
import { display } from "../../shared/display";
import { Panel } from "../../shared/panel";
import { formatBytes } from "../../shared/metrics/content-size";

export const periodFilterKeys = ["tenant_id", "user_id", "model", "channel", "date_from", "date_to"] as const;
export const filterSearch = (query: Record<string, string>) =>
  Object.fromEntries(periodFilterKeys.filter(key => query[key]).map(key => [key, query[key]]));

const dayMs = 86400000;
export function dateRange(days: number, end = new Date()) {
  const today = new Date(end.getTime() + 8 * 3600000);
  return { date_from: new Date(+today - (days - 1) * dayMs).toISOString().slice(0, 10), date_to: today.toISOString().slice(0, 10) };
}

export function numberText(value: unknown) {
  if (value == null) return "—";
  const [whole, fraction] = str(value).split(".");
  const formatted = /^-?\d+$/.test(whole) ? BigInt(whole).toLocaleString("zh-CN") : whole;
  const digits = fraction?.replace(/0+$/, "");
  return digits ? formatted + "." + digits : formatted;
}
export const percent = (value: unknown) => value == null ? "—" : numberText(value) + "%";
export const categoryNames: Record<string,string> = {
  personal_works: "私人作品", shared_works: "发布作品", product_reviews: "审核快照", conversations: "会话",
  messages: "消息", message_candidates: "候选消息", conversation_memories: "记忆", conversation_summaries: "摘要",
  conversation_states: "会话状态", conversation_saves: "存档", conversation_shares: "分享副本", account_profiles: "账号画像", assets: "附件",
};
export const purposes: Record<string,string> = {user: "用户直接请求", summary: "辅助 · 摘要", profile: "辅助 · 画像", system_preview: "辅助 · 系统预览", unknown: "未分类"};

function Metric({label, value, note}: {label: string; value: ReactNode; note?: ReactNode}) {
  return <div className="min-w-0 rounded-xl border bg-card px-4 py-3">
    <dt className="text-sm text-muted-foreground"><MetricLabel label={label} /></dt>
    <dd className="mt-1 break-words text-xl font-semibold tabular-nums">{value}</dd>
    {note && <dd className="mt-1 text-xs text-muted-foreground">{note}</dd>}
  </div>;
}
function ReportTime({data}: {data: Row}) {
  const window = object(data.window);
  return <p className="text-xs text-muted-foreground">{str(window.date_from)} 至 {str(window.date_to)}（北京时间） · 业务计费执行记录</p>;
}
const overviewPanel = "grid min-w-0 content-start overflow-hidden rounded-xl border bg-card";
const overviewHeading = "flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b px-4 py-2.5";
const overviewMetrics = "grid grid-cols-1 gap-px bg-border min-[370px]:grid-cols-2 @min-[56rem]:grid-cols-4 [&>div]:rounded-none [&>div]:border-0 [&>div]:px-4 [&>div]:py-3";
const statisticsFacts = "grid gap-2 @md:grid-cols-2 @2xl:grid-cols-3";
const statisticsFact = "min-w-0 rounded-md border bg-muted/30 px-3 py-2.5";
const statisticsValue = "mt-1 text-sm font-medium tabular-nums [overflow-wrap:anywhere]";

export function ModelMetrics({data, dashboard = false, overview = false}: {data: Row; dashboard?: boolean; overview?: boolean}) {
  const model = object(data.model);
  const auditMetrics: [string, string, boolean?][] = [
    ["完整记录用户人均 Token",numberText(model.tokens_per_known_user) + (model.known_user_count == null ? "" : "（" + numberText(model.known_user_count) + " 人）")],
    ["记录冲突请求",numberText(model.conflict_count),Number(model.conflict_count) > 0],
    ["待补用量",numberText(model.pending_usage_count),Number(model.pending_usage_count) > 0],
    ["结果待核对",numberText(model.pending_reconcile_count),Number(model.pending_reconcile_count) > 0],
    ["处理中（已预留）",numberText(model.reserved_count)],["账本实扣（积分）",credits(model.charged_microcredits)],
    ["期间最早请求",display(model.first_request_at,"created_at")],["最近用量更新",display(model.updated_at,"updated_at")],
  ];
  return <section className={overview ? overviewPanel : "grid gap-3"} aria-label="期间模型用量">
    {dashboard ? (
      <dl className="grid overflow-hidden rounded-xl border bg-card min-[370px]:grid-cols-2 xl:grid-cols-4">
        {[
          ["已知 Token", numberText(model.total_tokens), "输入 " + numberText(model.input_tokens) + " · 输出 " + numberText(model.output_tokens)],
          ["模型使用用户", numberText(model.user_count), numberText(model.request_count) + " 次已记录请求"],
          ["人均已知 Token", numberText(model.tokens_per_user), "完整记录的 Token ÷ 使用用户数"],
          ["单次平均 Token", numberText(model.tokens_per_request), "完整记录的 Token ÷ 完整请求数"],
        ].map(([name, value, note], index) => (
          <div key={name} className={"min-w-0 border-border px-4 py-4 sm:px-5 " + [
            "", "border-t min-[370px]:border-s min-[370px]:border-t-0", "border-t xl:border-s xl:border-t-0", "border-t min-[370px]:border-s xl:border-t-0",
          ][index]}>
            <dt className="text-sm text-muted-foreground"><MetricLabel label={name} /></dt>
            <dd className="mt-2 break-words text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>
            <dd className="mt-2 text-xs text-muted-foreground">{note}</dd>
          </div>
        ))}
      </dl>
    ) : <>
      <div className={overview ? overviewHeading : ""}><h2 className={overview ? "font-semibold" : "mb-1 font-semibold"}>期间模型用量</h2><ReportTime data={data}/></div>
      <dl className={overview ? overviewMetrics : "grid gap-2 sm:grid-cols-2 xl:grid-cols-4"}>
        <Metric label="模型使用用户" value={numberText(model.user_count)} note={numberText(model.request_count) + " 次已记录请求"} />
        <Metric label="已知 Token" value={numberText(model.total_tokens)} note={"输入 " + numberText(model.input_tokens) + " · 输出 " + numberText(model.output_tokens)} />
        <Metric label="人均已知 Token" value={numberText(model.tokens_per_user)} note="完整记录的 Token ÷ 全部模型使用用户" />
        <Metric label="单次平均 Token" value={numberText(model.tokens_per_request)} note="完整记录的 Token ÷ 完整记录请求数" />
      </dl>
    </>}
    <div className={"@container min-w-0 " + (overview ? "grid gap-2 border-t px-4 py-2.5 text-xs" : dashboard ? "grid gap-2 rounded-lg border bg-muted/20 px-4 py-2.5 text-xs" : "grid gap-2 text-xs")}>
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-muted-foreground">
        <span className="font-medium text-foreground"><MetricLabel label="Token 记录覆盖率" /> {percent(model.coverage_pct)}</span>
        <span><MetricLabel label="完整" /> {numberText(model.complete_count)} 次 · <MetricLabel label="部分" /> {numberText(model.partial_count)} 次 · <MetricLabel label="缺失" /> {numberText(model.missing_count)} 次</span>
      </p>
      <h3 className="text-sm font-medium">用量核对</h3>
      <dl className={statisticsFacts}>
        {auditMetrics.map(([label, value, attention]) => (
          <div key={label} className={statisticsFact}>
            <dt className="text-xs text-muted-foreground"><MetricLabel label={label} /></dt>
            <dd className={statisticsValue + (attention ? " text-warning" : "")}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  </section>;
}
export function ContentMetrics({data, overview = false}: {data: Row; overview?: boolean}) {
  const content = object(data.content);
  return <section className={overview ? overviewPanel : "grid gap-3"} aria-label="当前保留内容">
    <div className={overview ? overviewHeading : ""}><h2 className={overview ? "font-semibold" : "mb-1 font-semibold"}>{overview ? "当前内容存量" : "当前保留内容"}</h2>
      <p className="text-xs text-muted-foreground">{content.complete === false && "历史内容回填中，当前为已测部分 · "}截至 {display(data.as_of, "updated_at")}（北京时间）</p></div>
    <dl className={overview ? overviewMetrics : "grid gap-2 sm:grid-cols-2 xl:grid-cols-4"}>
      <Metric label="会话 / 消息" value={numberText(content.conversation_count) + " / " + numberText(content.message_count)} />
      <Metric label="私人及发布作品" value={numberText(content.work_count)} note={"私人 " + numberText(content.personal_work_count) + " · 发布 " + numberText(content.shared_work_count)} />
      <Metric label="已覆盖内容逻辑量" value={<Bytes value={content.total_bytes} />} note={content.complete === false ? "已测下界，历史内容回填中" : "结构化内容与用户拥有的附件"} />
      <Metric label="去重附件量" value={<Bytes value={content.asset_bytes} />} note="仅计已登记且就绪的对象" />
    </dl>
  </section>;
}
export function Bytes({value}: {value: unknown}) {
  return value == null ? <>—</> : <span title={numberText(value) + " B"}>{formatBytes(str(value))}</span>;
}
function StatisticsPanel({title, controls, compact, fixedHeight, children}: {title: string; controls?: ReactNode; compact?: boolean; fixedHeight?: boolean; children: ReactNode}) {
  if (!compact) return <Panel title={title}>{controls}{children}</Panel>;
  return <Card className={"min-w-0 gap-3 py-4" + (fixedHeight ? " statistics-usage-panel" : "")}>
    <CardHeader className="flex flex-wrap items-center justify-between gap-2 px-4"><CardTitle className="text-sm">{title}</CardTitle>{controls}</CardHeader>
    <CardContent className="min-w-0 px-4">{children}</CardContent>
  </Card>;
}
export function ContentBreakdown({data, compact = false}: {data: Row; compact?: boolean}) {
  const c = object(data.content);
  const categories = new Map(rows(c.categories).map(row => [str(row.category),row]));
  const pending = Array.isArray(c.pending_categories) ? c.pending_categories.map(str) : [];
  const dimensionNames: Record<string,string> = {user:"用户",assistant:"助手",narrator:"旁白",active:"活跃",inactive:"非活跃",enabled:"已启用",disabled:"已禁用",inferred:"已推断",confirmed:"已确认",deleted:"已删除",
    public:"公开",unlisted:"不公开列出",private:"私有",role:"角色",character:"角色",story:"故事",ready:"就绪",pending:"待确认",deleting:"删除中"};
  const sort = useReportSort();
  const contentRows = Object.entries(categoryNames).map(([category,name]) => {
    const waiting = pending.includes(category), fallback = waiting ? null : "0";
    return {item_count:fallback, structured_bytes:fallback, asset_bytes:fallback,...categories.get(category),category,name,waiting};
  });
  const dimensions = rows(c.dimensions).filter(row => row.dimension && (row.category !== "assets" || row.dimension === "ready"));
  return <StatisticsPanel title="当前内容构成" compact={compact} controls={compact && <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground"><span><MetricLabel label="待就绪" /> {numberText(c.pending_asset_count)} 个</span><span><MetricLabel label="删除中" /> {numberText(c.deleting_asset_count)} 个</span><MetricHelp label="内容统计口径" description="按当前实际保留副本计正文；附件按所有者去重。历史回填中的类别显示已测部分，尚未测量的数值显示为破折号。" /></div>}>
    {!compact && <p className="mb-3 text-xs text-muted-foreground">按实际保留副本计正文；附件按所有者去重。<MetricLabel label="待就绪" /> {numberText(c.pending_asset_count)} 个，<MetricLabel label="删除中" /> {numberText(c.deleting_asset_count)} 个。</p>}
    <ReportTable id="content-breakdown" label="当前内容构成" sort={sort}
      rows={sortReport(contentRows,sort.value,["item_count","structured_bytes","asset_bytes"])} rowKey={r=>r.category} columns={[
        {id:"name",header:"已覆盖类别",sortable:true,headerAccessory:<MetricHelp label="已覆盖类别"/>,cell:r=><>{r.name}{r.waiting && <small className="ms-2 text-muted-foreground">回填中</small>}</>},
        {id:"item_count",header:"保留条目",align:"end",sortable:true,headerAccessory:<MetricHelp label="保留条目"/>,cell:r=>numberText(r.item_count)},
        {id:"structured_bytes",header:"结构化内容",align:"end",sortable:true,headerAccessory:<MetricHelp label="结构化内容"/>,cell:r=><Bytes value={r.structured_bytes}/>},
        {id:"asset_bytes",header:"去重附件",align:"end",sortable:true,headerAccessory:<MetricHelp label="去重附件"/>,cell:r=><Bytes value={r.asset_bytes}/>},
      ]}/>
    {dimensions.length > 0 && <section className="@container mt-3 grid min-w-0 gap-2">
      <h3 className="text-sm font-medium">按内容类型和状态</h3>
      <dl className={statisticsFacts}>
        {dimensions.map(r => (
          <div key={str(r.category) + ":" + str(r.dimension)} className={statisticsFact}>
            <dt className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {categoryNames[str(r.category)]} · {str(r.dimension).split("/").map(part => dimensionNames[part] || display(part)).join(" / ")}
            </dt>
            <dd className={statisticsValue}>
              {numberText(r.item_count)} 条 <span className="text-xs font-normal text-muted-foreground">· <Bytes value={r.category === "assets" ? r.asset_bytes : r.structured_bytes} /></span>
            </dd>
          </div>
        ))}
      </dl>
    </section>}
  </StatisticsPanel>;
}
function UsageDistribution({data, compact}: {data: Row; compact?: boolean}) {
  const [group, setGroup] = useState("by_model");
  const sort = useReportSort();
  const items = sortReport(rows(data[group]), sort.value,["total_tokens","request_count","coverage_pct"]);
  const name = (key: string) => group === "by_channel" ? channelName(key) : group === "by_purpose" ? purposes[key] || key : key;
  const controls = <Tabs value={group} onValueChange={setGroup} className={compact ? "" : "mb-3"}><TabsList aria-label="用量分组">
      <TabsTrigger value="by_model">公开模型</TabsTrigger><TabsTrigger value="by_channel">接入渠道</TabsTrigger><TabsTrigger value="by_purpose">请求用途</TabsTrigger>
    </TabsList></Tabs>;
  return <StatisticsPanel title="用量分布" compact={compact} fixedHeight={compact && items.length > 0} controls={controls}>
    {!items.length ? <p className="text-sm text-muted-foreground">所选期间无记录</p> :
      <ReportTable<Row> id={"usage-" + group} label="用量分布" rows={items} rowKey={r=>str(r.key)} sort={sort}
        columns={[["key","分组"],["total_tokens","已知 Token"],["request_count","请求数"],["coverage_pct","覆盖率"]].map(([id,header])=>({
          id,header,sortable:true,align:id==="key" ? "start" : "end",headerAccessory:<MetricHelp label={header}/>,
          cell:r=>id==="key" ? name(str(r.key)) : id==="coverage_pct" ? percent(r[id]) : numberText(r[id]),
        }))}/>}
  </StatisticsPanel>;
}
function UsageTrend({data, compact}: {data: Row; compact?: boolean}) {
  const [selectedMetric, setMetric] = useState<string>();
  const observed = rows(data.trend);
  const hasTokenData = observed.some(row => row.total_tokens != null);
  const metric = selectedMetric ?? (hasTokenData ? "total_tokens" : "request_count");
  const byDay = new Map(observed.map(row => [str(row.day), row]));
  const window = object(data.window);
  // Preserve calendar spacing. An absent group means no recorded requests for this day.
  const points: Row[] = [];
  for (let day = Date.parse(str(window.date_from)), end = Date.parse(str(window.date_to)); day <= end; day += dayMs) {
    const label = new Date(day).toISOString().slice(0,10);
    points.push(byDay.get(label) ?? {day: label, request_count: "0", total_tokens: null});
  }
  const max = points.reduce((a, row) => { const n = BigInt(str(row[metric] ?? 0)); return n > a ? n : a; }, 0n);
  const label = metric === "total_tokens" ? "已知 Token" : "已记录请求数";
  const controls = <div className={"flex items-center gap-1 " + (compact ? "" : "mb-3")}><Tabs value={metric} onValueChange={setMetric}><TabsList aria-label="每日指标">
      <TabsTrigger value="total_tokens">已知 Token</TabsTrigger><TabsTrigger value="request_count">请求数</TabsTrigger>
    </TabsList></Tabs><MetricHelp label={metric === "total_tokens" ? "已知 Token" : "请求数"} /></div>;
  return <StatisticsPanel title="每日趋势" compact={compact} fixedHeight={compact && !!observed.length && !!points.length} controls={controls}>
    {observed.length && points.length ? <>{metric === "total_tokens" && !hasTokenData ? (
      <p className="statistics-usage-trend grid h-32 place-items-center rounded-lg bg-muted/30 px-3 text-center text-sm text-muted-foreground">所选期间的请求尚无完整 Token 记录</p>
    ) : <div className="statistics-usage-trend flex h-32 gap-2" role="group" aria-label={label + "每日趋势"}>
      <div aria-hidden="true" className="flex flex-col items-end justify-between text-[10px] tabular-nums text-muted-foreground">
        <span>{numberText(max)}</span><span>0</span>
      </div>
      <div className="flex min-w-0 flex-1 items-end border-b bg-[repeating-linear-gradient(to_top,transparent_0,transparent_calc(25%_-_1px),var(--border)_25%)]"
        style={{gap: points.length > 30 ? 1 : 4}}>
        {points.map(row => {
          const value = row[metric];
          const height = max > 0n && value != null ? Number(BigInt(str(value)) * 10000n / max) / 100 : 0;
          const valueText = value == null ? (str(row.request_count) === "0" ? "无请求" : "用量未知") : numberText(value);
          const description = str(row.day) + " · " + label + " " + valueText;
          return <Tooltip key={str(row.day)}>
            <TooltipTrigger asChild>
              <div role="img" tabIndex={0} aria-label={description}
                className="flex h-full min-w-0 flex-1 items-end justify-center rounded-sm hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring">
                <div className="w-full max-w-12 rounded-t-sm" style={{background: metricColor(metric), opacity: .8, height: height + "%"}} />
              </div>
            </TooltipTrigger>
            <TooltipContent sideOffset={4}>{description}</TooltipContent>
          </Tooltip>;
        })}
      </div>
    </div>}<div className="mt-1 flex justify-between gap-2 text-xs text-muted-foreground"><span>{str(points[0].day)}</span>{points.length > 1 && <span>{str(points[points.length - 1].day)}</span>}</div>
    </> : <p className="text-sm text-muted-foreground">所选期间无记录</p>}
  </StatisticsPanel>;
}
export function ModelBreakdown({data, compact = false}: {data: Row; compact?: boolean}) {
  return <div className={"grid min-w-0 grid-cols-1 items-start gap-4 [&>*]:min-w-0 [&>*>*]:min-w-0 " + (compact ? "@min-[56rem]:grid-cols-2" : "lg:grid-cols-2")}><UsageTrend data={data} compact={compact} /><UsageDistribution data={data} compact={compact} /></div>;
}
