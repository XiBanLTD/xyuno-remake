import { Checkbox } from '@/components/ui/checkbox'
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { MetricHelp } from "./metric-help";
import { ReportTable } from "./report-table";
import { type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { useReportSort, sortReport } from "./report-sort";
import { defaultTablePageSize, FilterField, PagePicker } from "@xinyuzhou/admin-ui";
import { PageSelectionCheckbox } from "./page-selection-checkbox";
import { TableText } from "@/components/ui/table";
import { MetricLabel } from "./metric-help";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DashboardTrend, featureTrendSeries } from "./dashboard-trend";
import { WorksCharts } from "./works-charts";
import { useOverviewComparison } from "./overview-comparison";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { GuardedDialog } from "@/components/shared/dialog";
import {
  cardScroll,
  cardTableScroll,
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableCell,
  TableRow,
} from "@/components/ui/table";
import { adminRequest, rows, str, type Row, type Value } from "./api";
import { BoardCharts, PeriodSelector } from "./operations-board";
import { useAdmin } from "./session";
import { useQuery } from "./pages";
import { ActionDialog, Choice } from "./components";
import {
  DashboardIndicators, FailureReasons, MetricCards, WeightHistory, WorkMetrics, percent,
} from "./dashboard-details";
import { formSpec, type FormSpec } from "./forms";
const views: [string, string][] = [
  ["overview", "总览"],
  ["realtime", "实时"],
  ["features", "功能"],
  ["works", "作品"],
  ["users", "用户"],
  ["push", "推流"],
];
const labels: Record<string, string> = {
  online: "实时在线",
  online_peak: "区间在线峰值",
  average_online_minutes: "平均在线分钟",
  dau: "DAU",
  wau: "WAU",
  mau: "MAU",
  new_users: "新增用户",
  d1_retention: "次日留存",
  active_works: "活跃作品",
  logged_in_count: "登录在线",
  guest_count: "游客在线",
  active_sessions: "活跃会话",
  voice_playing: "声音播放",
  duration_buckets: "在线时长分布",
  feature_top: "功能 Top5",
  funnel: "转化漏斗",
  alerts: "业务异常",
  errors: "业务异常",
  heatmap: "功能 × 小时",
  sources: "新增来源",
  segments: "用户分层",
  cohorts: "新用户留存率",
  audits: "权重变更时间线",
  online_series: "在线人数",
  features: "功能使用",
  trends: "功能趋势",
  works_top: "热门作品 Top10",
  works: "作品表现",
  series: "实时曲线",
  stickiness: "粘性",
  wau_latest: "WAU",
  mau_latest: "MAU",
};
function RefreshTime({ timestamp, interval }: { timestamp: string; interval: string }) {
  const timeZone = "Asia/Shanghai";
  const updated = new Date(timestamp);
  const today = updated.toLocaleDateString("zh-CN", { timeZone }) === new Date().toLocaleDateString("zh-CN", { timeZone });
  const day = today ? "" : updated.toLocaleDateString("zh-CN", { timeZone, month: "long", day: "numeric" }) + " ";
  const time = updated.toLocaleTimeString("zh-CN", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false });
  return <Tooltip>
    <TooltipTrigger asChild>
      <time dateTime={timestamp} tabIndex={0} className="cursor-help whitespace-nowrap rounded-sm text-xs tabular-nums text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
        更新于 {day}{time}
      </time>
    </TooltipTrigger>
    <TooltipContent side="bottom" sideOffset={4}>
      <p>数据更新于 {updated.toLocaleString("zh-CN", { timeZone, hour12: false })}</p>
      {interval && <p>每 {interval} 分钟更新</p>}
    </TooltipContent>
  </Tooltip>;
}
function Panel({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return <section className="min-w-0 rounded-xl border bg-card text-card-foreground">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
      <h2 className="text-base font-semibold"><MetricLabel label={title} /></h2>
      {actions}
    </header>
    <div className="min-w-0 p-4 sm:p-5">{children}</div>
  </section>;
}
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section className="board-section" aria-labelledby={id}>
    <header className="board-section-heading"><h2 id={id}>{title}</h2></header>
    {children}
  </section>;
}
function ContentHeat({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return enabled ? <Section id="overview-content" title="内容热度">{children}</Section> : <>{children}</>;
}
function HeatRanking({ title, dimension, items }: { title: string; dimension: string; items: Row[] }) {
  const ranking = useReportSort();
  const ranked = sortReport(items.map((item,i)=>({...item,rank:i+1} as Row)), ranking.value,["work_count","heat"]);
  return <Panel title={title}>
    {items.length ? <ReportTable<Row> id={"dashboard-rank-" + dimension} label={title} sort={ranking} rows={ranked}
      rowKey={item => str(item.id)} columns={[
        {id:"rank",header:"排名",align:"end",cell:item=>str(item.rank)},
        {id:"name",header:dimension,sortable:true,cell:item=>str(item.name)},
        {id:"work_count",header:"作品数",sortable:true,align:"end",cell:item=>str(item.work_count)},
        {id:"heat",header:"总热度",sortable:true,align:"end",cell:item=>str(item.heat)},
      ]}/> : <p className="py-6 text-center text-sm text-muted-foreground">暂无符合条件的{dimension}</p>}
  </Panel>;
}
export function Analytics() {
  const { token } = useAdmin();
  const [query, setQuery] = useQuery();
  const view = query.view || "overview",
    range = query.range || (view === "overview" ? "30d" : "24h");
  const isCustomRange = range === "custom";
  const [filtersOpen, setFiltersOpen] = useState(isCustomRange);
  useEffect(() => { setFiltersOpen(isCustomRange); }, [isCustomRange]);
  const filterCount = ["tenant_id", "kind", "moderation_status", "tag", "author", ...(view === "push" ? ["push_q"] : [])]
    .filter(field => query[field]).length + Number(isCustomRange);
  const [draft, setDraft] = useState({
    tenant_id: query.tenant_id || "",
    kind: query.kind || "",
    moderation_status: query.moderation_status || "",
    tag: query.tag || "",
    author: query.author || "",
    from: query.from || "",
    to: query.to || "",
    push_q: query.push_q || "",
  });
  const [data, setData] = useState<Row>({}),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    [selected, setSelected] = useState<string[]>([]),
    [localDetail, setDetail] = useState<Row | undefined>(),
    [spec, setSpec] = useState<FormSpec | undefined>(),
    [version, refresh] = useState(0),
    [workSort, setWorkSort] = useState<TableSort>(null);
  const featureSort = useReportSort(), cardSort = useReportSort();
  const pushMatch = /^(name|published_at|conversation_turns|likes|collections|heat|multiplier):(asc|desc)$/.exec(query.sort || "");
  const activeSort = view === "push" ? pushMatch ? {columnId:pushMatch[1], direction:pushMatch[2] as "asc"|"desc"} : null : workSort;
  function changeWorkSort(next:TableSort) {
    if (view === "push") { setSelected([]); setQuery({sort:next ? next.columnId + ":" + next.direction : undefined,push_page:undefined}); }
    else setWorkSort(next);
  }
  const epoch = useRef(0);
  const params = new URLSearchParams({ view, range });
  if (view === "push") {
    params.set("push_limit", String(defaultTablePageSize));
    if (pushMatch) params.set("sort",pushMatch[0]);
  }
  for (const k of [
    "tenant_id",
    "kind",
    "moderation_status",
    "tag",
    "author",
    "push_page",
    "push_q",
  ])
    if (query[k]) params.set(k, query[k]);
  let validation = "";
  if (range === "custom") {
    const from = new Date(query.from || ""),
      to = new Date(query.to || "");
    if (
      !Number.isFinite(+from) ||
      !Number.isFinite(+to) ||
      +to <= +from
    )
      validation = "请选择有效的起止时间，结束时间须晚于开始时间。";
    else {
      params.set("from", from.toISOString());
      params.set("to", to.toISOString());
    }
  }
  const key = params.toString();
  useEffect(() => {
    setData({});
    setSelected([]);
    setDetail(undefined);
  }, [token, key, validation]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let pollMs = 60_000;
    async function load() {
      clearTimeout(timer);
      const n = ++epoch.current;
      if (validation) {
        setLoading(false);
        setError(validation);
        return;
      }
      setLoading(true);
      setError("");
      try {
        const r = await adminRequest(token, "product/dashboard?" + key);
        if (active && n === epoch.current) {
          if (view === "realtime" && r.sample_status) pollMs = 60_000;
          else if (r.refresh_interval_minutes) {
            const due = Date.parse(str(r.refreshed_at)) + Number(r.refresh_interval_minutes) * 60_000;
            pollMs = Math.max(15_000, due - Date.now() + 5_000);
          }
          setData(r);
          setSelected([]);
        }
      } catch (e) {
        if (active && n === epoch.current) {
          if ([401,403].includes((e as {status:number}).status)) setData({});
          setError((e as Error).message);
        }
      } finally {
        if (active && n === epoch.current) {
          setLoading(false);
          if (view !== "push") timer = setTimeout(load, pollMs);
        }
      }
    }
    void load();
    window.addEventListener("dashboard-interval-changed", load);
    return () => {
      active = false;
      epoch.current++;
      clearTimeout(timer);
      window.removeEventListener("dashboard-interval-changed", load);
    };
  }, [token, key, validation, version, view]);
  useEffect(
    () =>
      setDraft({
        tenant_id: query.tenant_id || "",
        kind: query.kind || "",
        moderation_status: query.moderation_status || "",
        tag: query.tag || "",
        author: query.author || "",
        from: query.from || "",
        to: query.to || "",
        push_q: query.push_q || "",
      }),
    [
      query.tenant_id,
      query.kind,
      query.moderation_status,
      query.tag,
      query.author,
      query.from,
      query.to,
      query.push_q,
    ],
  );
  const pushOffset = data.push_page && data.push_page_size ? (Number(data.push_page) - 1) * Number(data.push_page_size) : undefined;
  const workRows = rows(data.works || data.works_top);
  const works = view === "push" ? workRows : sortReport(workRows,workSort,["heat","conversation_turns","likes","collections","multiplier"]);
  const comparison = useOverviewComparison(token, view === "overview" && !validation && data.range === range ? data : {}, range, query);
  const detail = view === "features" && query.feature
    ? rows(data.features).find(row => row.feature === query.feature)
    : localDetail;
  const featureLabels = Object.fromEntries(rows(data.features).map(row => [str(row.feature), str(row.label)]));
  function detailPanel(kind: string) {
    if (data[kind] === undefined) return null;
    return <Panel title={labels[kind]}>
      <AnalyticsDetail kind={kind} data={data[kind]} featureLabels={featureLabels} />
    </Panel>;
  }
  return (
    <Tabs value={view} onValueChange={id => setQuery({ view: id, range, feature: undefined, push_page: undefined })} className="@container min-w-0 gap-4">
      <div className="analytics-toolbar flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b">
        <TabsList aria-label="数据看板视图" className="h-11 w-full justify-between gap-1 rounded-none bg-transparent p-0 @sm:w-fit @sm:gap-2">
          {views.map(([id, name]) => (
            <TabsTrigger key={id} value={id}
              className="relative h-full min-w-0 rounded-none border-0 px-2 hover:text-foreground data-[state=active]:bg-transparent data-[state=active]:text-primary after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 data-[state=active]:after:bg-primary @sm:px-3 @sm:after:inset-x-3">
              {name}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="flex min-w-0 flex-wrap items-center gap-2 py-1.5">
          <PeriodSelector range={range} onChange={range => setQuery({ range, push_page: undefined })} />
          <Button type="button" variant="outline" size="sm" aria-expanded={filtersOpen}
            aria-controls="analytics-filters" onClick={() => setFiltersOpen(open => !open)}>
            筛选{filterCount > 0 && ` · ${filterCount}`}
          </Button>
          <div className="inline-flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => refresh(v => v + 1)}>{view === "push" ? "刷新" : "读取最新数据"}</Button>
            {data.refreshed_at && <RefreshTime timestamp={str(data.refreshed_at)} interval={str(data.refresh_interval_minutes)} />}
          </div>
        </div>
      </div>
      <div id="analytics-filters" hidden={!filtersOpen}>
        <form
          className="flex min-w-0 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ ...draft, push_page: undefined });
          }}
        >
          <Choice
            inline
            label="时间范围"
            value={range}
            options={[
              ["24h", "24小时"],
              ["7d", "7日"],
              ["30d", "30日"],
              ["90d", "90日"],
              ["custom", "自定义"],
            ]}
            onChange={(v) => setQuery({ range: v, push_page: undefined })}
          />
          {Object.entries(draft)
            .filter(
              ([k]) =>
                !(["from", "to"].includes(k) && range !== "custom") &&
                !(k === "push_q" && view !== "push"),
            )
            .map(([k, v]) =>
              k === "kind" || k === "moderation_status" ? (
                <Choice
                  inline
                  key={k}
                  label={k === "kind" ? "作品类型" : "审核状态"}
                  value={v}
                  options={k === "kind"
                    ? [["", "全部"], ["character", "角色"], ["story", "故事"]]
                    : [["", "全部"], ["approved", "通过"], ["taken_down", "已下架"]]}
                  onChange={value => setDraft({ ...draft, [k]: value })}
                />
              ) : k === "from" || k === "to" ? (
                <DatePicker withTime key={k} label={k === "from" ? "开始时间" : "结束时间"} value={v} onChange={value => setDraft({ ...draft, [k]: value })} />
              ) : (
                <FilterField key={k} label={{ tenant_id: "租户", tag: "标签", author: "作者 / 账号 ID", push_q: "搜索作品" }[k]!}>
                  <Input
                    type="text"
                    value={v}
                    onChange={e => setDraft({ ...draft, [k]: e.target.value })}
                  />
                </FilterField>
              )
            )}
          <div className="flex items-center gap-1">
            <Button size="sm">应用筛选</Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft({
                  tenant_id: "",
                  kind: "",
                  moderation_status: "",
                  tag: "",
                  author: "",
                  from: "",
                  to: "",
                  push_q: "",
                });
                setQuery({
                  tenant_id: undefined,
                  kind: undefined,
                  moderation_status: undefined,
                  tag: undefined,
                  author: undefined,
                  push_q: undefined,
                  push_page: undefined,
                  from: undefined, to: undefined,
                  range: range === "custom" ? (view === "overview" ? "30d" : "24h") : range,
                });
              }}
            >
              重置筛选
            </Button>
          </div>
        </form>
      </div>
      <TabsContent value={view} className="grid min-w-0 gap-4">
      {loading && !Object.keys(data).length && <DeferredLoading><p role="status">正在读取…</p></DeferredLoading>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {data.snapshot_stale === true && <p role="status">统计快照已超过更新周期，仍显示上次汇总。</p>}
      {view === "realtime" && data.sample_status && <p className="text-sm text-muted-foreground">
        {data.sample_status === "missing" ? "所选范围暂无可核实的在线和任务采样。" :
          `${data.sample_status === "stale" ? "采样延迟，仅显示最后一次读数" : "最近采样"} · ${new Date(str(data.sampled_at)).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai",hour12:false})}`}
      </p>}
      {view !== "overview" && (data.kpis || data.online) && <DashboardIndicators view={view} data={data} comparison={comparison} />}
      {view === "overview" && !validation && data.range === range && data.kpis && <>
        <section className="board-section" aria-labelledby="overview-indicators">
          <header className="board-section-heading"><h2 id="overview-indicators">核心指标</h2></header>
          <DashboardIndicators view={view} data={data} comparison={comparison} />
        </section>
        <BoardCharts data={data} range={range} filters={query} comparison={comparison}/>
      </>}
      {view === "realtime" && <>
        <Section id="realtime-trend" title="在线趋势">
          <Panel title="报表快照内的近 60 分钟在线曲线">
            <DashboardTrend key={key} items={rows(data.series)} fields={["logged_in_count", "guest_count", "active_sessions"]}
              periodField="captured_at" seriesLabels={labels} units={{logged_in_count:"人",guest_count:"人",active_sessions:"个"}}
              description="每个时间点显示采样时在线的用户、游客和活跃会话数。" />
          </Panel>
        </Section>
        {data.errors !== undefined && <Section id="realtime-errors" title="异常明细">{detailPanel("errors")}</Section>}
      </>}
      {view === "features" && (
        <>
          {query.feature && data.features && !detail && <p role="status" className="text-sm text-muted-foreground">
            所选范围内没有该功能的调用记录。<Button variant="link" onClick={() => setQuery({feature:undefined})}>清除选择</Button>
          </p>}
          <Section id="features-trend" title="调用趋势">
          <Panel title="功能趋势">
            <DashboardTrend key={key} {...featureTrendSeries(rows(data.trends))} periodField="bucket" seriesLabels={featureLabels}
              units="次" bar={range === "7d"} description={`按${range === "24h" ? "小时" : ["30d","7d"].includes(range) ? "日" : "周"}汇总各功能调用次数，横轴为各时段起点。`} />
          </Panel>
          {detailPanel("heatmap")}
          </Section>
          <Section id="features-usage" title="使用明细">
          <Panel title="功能使用">
            <ReportTable<Row> id="dashboard-features" label="功能使用" sort={featureSort}
              rows={sortReport(rows(data.features),featureSort.value,["calls","users","cancelled"])}
              rowKey={r=>str(r.feature)} empty="所选时段暂无功能使用记录" columns={[
                {id:"label",header:"功能",sortable:true,cell:r=>str(r.label || r.feature)},
                ...[["calls","次数"],["users","人数"],["cancelled","取消"]].map(([id,header]):DataColumn<Row>=>({
                  id,header,headerAccessory:<MetricHelp label={header}/>,sortable:true,align:"end",cell:r=>str(r[id]),
                })),
                {id:"detail",header:"详情",cell:r=><Button variant="link" onClick={()=>setQuery({feature:str(r.feature)})}>功能明细</Button>},
              ]}/>
          </Panel>
          </Section>
        </>
      )}
      {view === "users" && (
        <>
          <Section id="users-activity" title="活跃概览">
            <MetricCards columns="@md:grid-cols-3" items={[
              ["用户粘性（DAU / MAU）", percent(data.stickiness)],
              ["周活跃用户", str(data.wau_latest) || "—"],
              ["月活跃用户", str(data.mau_latest) || "—"],
            ]} />
          <Panel title="DAU / WAU / MAU">
            <DashboardTrend key={key} periodField="day" seriesLabels={labels} units="人"
              description="日、周、月活跃用户分别统计截至当天的 1 天、7 天、30 天内有活跃记录的去重用户数。"
              items={rows(data.dau).map((r) => ({
                ...r,
                wau: rows(data.wau).find((w) => w.day === r.day)?.wau ?? null,
                mau: rows(data.mau).find((m) => m.day === r.day)?.mau ?? null,
              }))}
              fields={["dau", "wau", "mau"]}
              bar={range === "7d"}
            />
          </Panel>
          </Section>
          {(data.sources !== undefined || data.segments !== undefined) && <Section id="users-sources" title="来源与分群">
            <div className="grid gap-4 @2xl:grid-cols-2">{detailPanel("sources")}{detailPanel("segments")}</div>
          </Section>}
          {data.cohorts !== undefined && <Section id="users-retention" title="留存">{detailPanel("cohorts")}</Section>}
        </>
      )}
      {view === "works" && <WorksCharts key={key} works={workRows} />}
      <ContentHeat enabled={view === "overview"}>
      {["overview", "works", "push"].includes(view) && (
        <Panel title={view === "push" ? "推流权重" : view === "overview" ? labels.works_top : "作品表现"} actions={view === "push" ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">已选 {selected.length} 个作品</span>
              <Button
                disabled={
                  loading || !data.can_write || !selected.length || selected.length > 200
                }
                onClick={() =>
                  setSpec(formSpec("dashboard", "加精作品", {}, selected))
                }
              >
                批量加精
              </Button>
              <Button
                variant="outline"
                disabled={
                  loading || !data.can_write || !selected.length || selected.length > 200
                }
                onClick={() =>
                  setSpec(formSpec("dashboard", "撤销加精", {}, selected))
                }
              >
                撤销加精
              </Button>
              {!data.can_write && <span>当前身份只可查看</span>}
            </div>
          ) : view === "overview" ? (
            <Choice inline
              label="榜内排序"
              value={workSort?.columnId || "heat"}
              options={[
                ["heat", "热度"],
                ["conversation_turns", "对话轮次"],
                ["likes", "点赞"],
                ["collections", "收藏"],
                ["multiplier", "权重"],
                ["published_at", "最新发布"],["name", "作品名"],
              ]}
              onChange={field=>setWorkSort({columnId:field,direction:"desc"})}
            />
          ) : undefined}>
          <ReportTable<Row> id={"dashboard-" + view} label={view === "push" ? "推流作品" : "作品表现"}
            sort={{value:activeSort,onSort:changeWorkSort}} numbered={view==="push"} offset={pushOffset}
            rows={works} rowKey={r=>str(r.id)} empty="暂无符合条件的作品" columns={[
              ...(view==="push" ? [{
                id:"selection",kind:"selection",fixed:true,label:"选择作品",
                header:<PageSelectionCheckbox label="选择本页作品" ids={works.map(r=>str(r.id))}
                  selected={selected} onChange={setSelected} disabled={!data.can_write || loading}/>,
                cell:(r:Row)=><Checkbox  aria-label={"选择 " + str(r.name)} disabled={!data.can_write || loading}
                  checked={selected.includes(str(r.id))} onCheckedChange={e=>setSelected(prev=>(e === true)
                    ? [...prev,str(r.id)] : prev.filter(id=>id!==r.id))}/>,
              } satisfies DataColumn<Row>] : []),
              {id:"name",header:"作品",sortable:true,cell:r=><Button className="h-auto justify-start px-0 text-start" variant="link" onClick={()=>setDetail(r)}>
                <TableText interactive>{str(r.name)}</TableText></Button>},
              ...[["conversation_turns","对话轮次"],["likes","点赞"],["collections","收藏"],["heat","热度"],["multiplier","权重"]].map(([id,header]):DataColumn<Row>=>({
                id,header,headerAccessory:<MetricHelp label={header}/>,sortable:true,align:"end",cell:r=>str(r[id]),
              })),
              {id:"trend",header:"7日走势",headerAccessory:<MetricHelp label="7日走势"/>,cell:r=><WorkTrend work={r} onDetails={()=>setDetail(r)}/>},
            ]}/>
          {view === "push" && (
            <nav aria-label="推流作品分页" className="@container mt-3 border-t pt-3 text-sm">
              <div className="grid items-center gap-2 @3xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
              <span className="text-start text-muted-foreground">共 {str(data.push_total) || "0"} 个作品{Number(data.push_total) >= 500 && "（本次候选范围）"}</span>
              <div className="flex flex-wrap items-center justify-center gap-3">
              <Button
                disabled={Number(query.push_page || 1) <= 1}
                onClick={() =>
                  setQuery({
                    push_page: String(Number(query.push_page || 1) - 1),
                  })
                }
              >
                上一页
              </Button>
              <PagePicker page={Number(data.push_page || 1)} disabled={loading}
                totalPages={Math.max(1, Math.ceil(Number(data.push_total || 0) / Number(data.push_page_size || defaultTablePageSize)))}
                onChange={page => setQuery({push_page:String(page)})}/>
              <Button
                disabled={!data.push_has_more}
                onClick={() =>
                  setQuery({
                    push_page: String(Number(query.push_page || 1) + 1),
                  })
                }
              >
                下一页
              </Button>
              </div></div>
            </nav>
          )}
        </Panel>
      )}
      {view === "overview" && data.authors_top && <div className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
        <HeatRanking title="热门作者 Top10" dimension="作者" items={rows(data.authors_top)} />
        <HeatRanking title="热门题材 Top10" dimension="题材" items={rows(data.genres_top)} />
        {Array.isArray(data.cards_top) && <Panel title="热门卡片 Top10">
          {rows(data.cards_top).length ? <ReportTable<Row> id="dashboard-top-cards" label="热门卡片 Top10" sort={cardSort}
            rows={sortReport(rows(data.cards_top).map((r,i)=>({...r,rank:i+1} as Row)),cardSort.value,["heat"])}
            rowKey={card=>str(card.id)} columns={[
              {id:"rank",header:"排名",align:"end",cell:r=>str(r.rank)},
              {id:"name",header:"角色卡",sortable:true,cell:r=><Button variant="link" className="h-auto px-0 text-start" onClick={()=>setDetail(r)}>{str(r.name)}</Button>},
              {id:"heat",header:"热度",align:"end",sortable:true,cell:r=>str(r.heat)},
            ]}/> : <p className="py-6 text-center text-sm text-muted-foreground">暂无符合条件的角色卡</p>}
        </Panel>}
      </div>}
      </ContentHeat>
      {view === "overview" && data.alerts !== undefined && <Section id="overview-alerts" title="待处理明细">{detailPanel("alerts")}</Section>}
      {view === "push" && detailPanel("audits")}
      </TabsContent>
      {detail && (
        <GuardedDialog
          title={str(detail.name || detail.label) || "详情"}
          initialFocus="title"
          wide
          onClose={() => { setDetail(undefined); if (query.feature) setQuery({feature:undefined}); }}
        >
          {view === "features" ? (
            <>
              <MetricCards items={[
                ["调用次数", str(detail.calls)], ["调用人数", str(detail.users)], ["成功次数", str(detail.successes)],
                ["取消次数", str(detail.cancelled)],
              ]} />
              <section><h3 className="mb-2 font-medium">业务异常</h3><FailureReasons items={rows(detail.failure_reasons)} /></section>
            </>
          ) : <WorkMetrics work={detail} />}
        </GuardedDialog>
      )}
      {spec && (
        <ActionDialog
          spec={spec}
          onClose={() => setSpec(undefined)}
          onSaved={() => {
            setSpec(undefined);
            setSelected([]);
            refresh((v) => v + 1);
          }}
        />
      )}
    </Tabs>
  );
}

function WorkTrend({work, onDetails}: {work: Row; onDetails: () => void}) {
  const days = rows(work.trend_7d);
  if (!days.length) return <span className="text-muted-foreground">无记录</span>;
  const max = Math.max(1, ...days.map(day => Number(day.conversation_turns)));
  return <button type="button" onClick={onDetails} aria-label={str(work.name) + "近 7 天对话轮次明细"}
    className="inline-flex h-8 items-end gap-px rounded-sm p-1 hover:bg-muted">
    {days.map(day => <span key={str(day.day)} className="w-1.5 rounded-t-sm bg-primary"
      title={str(day.day) + " · " + str(day.conversation_turns) + " 轮对话"}
      style={{height: Math.max(1, Number(day.conversation_turns) / max * 22)}} />)}
  </button>;
}

function AnalyticsDetail({
  kind,
  data,
  featureLabels,
}: {
  kind: string;
  data: Value | undefined;
  featureLabels: Record<string, string>;
}) {
  const items = rows(data);
  if (kind === "alerts" || kind === "errors") return <FailureReasons items={items} />;
  if (kind === "audits") return <WeightHistory items={items} />;
  if (kind === "cohorts")
    return (
      <div className="space-y-3">
        <div className="space-y-1 text-sm leading-relaxed text-muted-foreground">
          <p>每行是同一天注册的新用户。横着看，能看到这批人中有多少在注册后的第 1、3、7、14、30 天回来使用。每列只看对应那一天，有过活跃记录就算回访，中间几天是否使用都不影响。</p>
          <p>例如，11 月 1 日注册了 100 人，其中 20 人在 11 月 8 日回来使用，第 7 天留存率就是 20%。</p>
        </div>
        {items.length ? (
          <>
            <Table scrollWithinCard>
              <TableHeader>
                <TableRow>
                  <TableHead><MetricLabel label="注册日期" /></TableHead>
                  {["注册人数", "次日", "第 3 天", "第 7 天", "第 14 天", "第 30 天"].map((label) => (
                    <TableHead key={label} className="text-end"><MetricLabel label={label} description={label === "次日" || label.startsWith("第") ? `这批用户中，注册后${label === "次日" ? "第 1 天" : label}有活跃记录的人数 ÷ 该行注册人数。观察日结束后才显示比例。` : undefined} /></TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((r) => (
                  <TableRow key={str(r.cohort)}>
                    <TableCell>{str(r.cohort)}</TableCell>
                    <TableCell className="text-end tabular-nums">{str(r.registered)}</TableCell>
                    {["d1_rate", "d3_rate", "d7_rate", "d14_rate", "d30_rate"].map((k) => (
                      <TableCell key={k} className="text-end tabular-nums" style={{
                        backgroundColor: `color-mix(in srgb, var(--chart-1) ${Number(r[k] || 0) * 40}%, var(--card))`,
                      }}>
                        {r[k] == null ? "—" : `${(Number(r[k]) * 100).toFixed(1)}%`}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="text-sm text-muted-foreground">“—”表示截至数据更新时间，观察日还没过完（按北京时间）。观察日结束后才显示百分比，无人回访时显示 0.0%。</p>
          </>
        ) : <p className="text-sm text-muted-foreground">所选时段暂无新注册用户。</p>}
      </div>
    );
  if (!items.length) return <p className="text-muted-foreground">暂无记录</p>;
  if (
    [
      "duration_buckets",
      "feature_top",
      "sources",
      "segments",
    ].includes(kind)
  ) {
    const metric =
      kind === "feature_top"
        ? "calls"
        : ["sources", "segments"].includes(kind)
          ? "count"
          : "value";
    const max = Math.max(1, ...items.map((r) => Number(r[metric] || 0)));
    return (
      <div className={cardScroll + " grid gap-3"}>
        {items.map((r, i) => (
          <div key={i}>
            <div className="flex justify-between gap-3 text-sm">
              <span>{str(r.label || r.source || r.segment || r.feature)}</span>
              <strong>{str(r[metric])}</strong>
            </div>
            <div className="mt-1 h-3 rounded bg-muted">
              <div
                className="h-3 rounded bg-primary"
                style={{ width: `${(Number(r[metric] || 0) / max) * 100}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (kind === "heatmap") return <FeatureHeatmap items={items} featureLabels={featureLabels} />;
  return null;
}

function FeatureHeatmap({items, featureLabels}: {items: Row[]; featureLabels: Record<string,string>}) {
    const [picked, setPicked] = useState<{feature: string; hour: number}>();
    const byFeature = new Map<string, Map<number, number>>();
    let maximum = 1;
    for (const item of items) {
      const feature = str(item.feature);
      const hours = byFeature.get(feature) ?? new Map();
      const calls = Number(item.calls);
      hours.set(Number(item.hour), calls);
      byFeature.set(feature, hours);
      maximum = Math.max(maximum, calls);
    }
    const hours = Array.from({length: 24}, (_, hour) => hour);
    const features = [...byFeature.keys()];
    const active = picked && byFeature.has(picked.feature) ? picked : {feature: features[0], hour: 0};
    return <><div className={cardTableScroll}><table className="w-full text-xs">
      <thead><tr><th scope="col" className="text-left">功能 / 时</th>
        {hours.map(hour => <th scope="col" key={hour} className="px-0.5 text-muted-foreground">{hour}</th>)}
      </tr></thead>
      <tbody>{[...byFeature].map(([feature, buckets]) =>
        <tr key={feature}><th scope="row" className="whitespace-nowrap pe-2 text-left">{featureLabels[feature] || feature}</th>
          {hours.map(hour => {
            const calls = buckets.get(hour) ?? 0;
            const isActive = active.feature === feature && active.hour === hour;
            return <td key={hour} className="p-px"><button type="button" className="block min-w-6 rounded-sm text-center leading-6 aria-pressed:ring-1 aria-pressed:ring-primary"
              aria-label={`${featureLabels[feature] || feature} · ${hour} 时 · ${calls} 次`}
              tabIndex={isActive ? 0 : -1} aria-pressed={!!picked && isActive}
              onFocus={() => setPicked({feature, hour})} onClick={() => setPicked({feature, hour})}
              onKeyDown={event => {
                const row = features.indexOf(feature);
                const moves: Record<string,[number,number]> = {ArrowLeft:[row,hour-1], ArrowRight:[row,hour+1], ArrowUp:[row-1,hour], ArrowDown:[row+1,hour]};
                const next = moves[event.key];
                if (!next) return;
                event.preventDefault();
                event.currentTarget.closest("tbody")?.rows[next[0]]?.cells[next[1] + 1]?.querySelector("button")?.focus();
              }}
              style={{backgroundColor: `color-mix(in srgb, var(--chart-1) ${calls / maximum * 45}%, var(--muted))`}}
              title={`${featureLabels[feature] || feature} · ${hour} 时 · ${calls} 次`}>{calls}</button></td>;
          })}
        </tr>)}</tbody>
    </table></div>
      <p className="mt-2 text-sm text-muted-foreground" aria-live="polite">{picked && byFeature.has(picked.feature)
        ? `${featureLabels[picked.feature] || picked.feature} · ${picked.hour}:00–${picked.hour}:59 · 所选周期累计调用 ${byFeature.get(picked.feature)?.get(picked.hour) ?? 0} 次`
        : "按小时汇总所选周期内的调用次数，颜色越深表示次数越多。"}</p>
    </>;
}
