import { ReadSnapshots, readSnapshotGeneration } from "@xinyuzhou/admin-ui";
import { getActiveTarget, getTargetEpoch } from "../../infra/target";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { type TableSort } from "@xinyuzhou/admin-ui";
import { useReportSort, sortReport } from "../../shared/lists/report-sort";
import { defaultTablePageSize, FilterField } from "@xinyuzhou/admin-ui";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { Fragment, useEffect, useRef, useState } from "react";
import { WorksCharts } from "./works-charts";
import { useOverviewComparison } from "./overview-comparison";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { GuardedDialog } from "@/components/shared/dialog";
import { adminRequest, rows, str, type Row } from "../../infra/api";
import { BoardCharts, PeriodSelector } from "../workbench/operations-board";
import { useAdmin } from "../../auth/session";
import { useQuery } from "../../infra/query";
import { ActionDialog } from "../../shared/action-dialog";
import { Choice } from "../../shared/choice";
import { DashboardIndicators, FailureReasons, MetricCards, WorkMetrics } from "./dashboard-details";
import { type FormSpec } from "../../shared/operations/forms";
import { labels, Panel, Section, ContentHeat, RefreshTime, AnalyticsDetail } from "./dashboard-parts";
import { RealtimeView, FeaturesView, UsersView, TopLists } from "./dashboard-views";
import { WorksPanel } from "./dashboard-works";
import { localOnlinePreviewTenant, needsLocalOnlinePreview, withLocalOnlinePreview } from "./local-online-preview";
const pushSnapshots = new ReadSnapshots<Row>();
const views: [string, string][] = [
  ["overview", "总览"],
  ["realtime", "实时"],
  ["features", "功能"],
  ["works", "作品"],
  ["users", "用户"],
  ["push", "推流"],
];
const MAX_CUSTOM_DAYS = 92;
const shanghaiDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
/** Shanghai date of a query value; older links carrying instants map to their Shanghai day. */
function customDay(value?: string) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const instant = new Date(value);
  return Number.isFinite(+instant) ? shanghaiDay.format(instant) : "";
}
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);
function shiftDay(day: string, days: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}
/** The other end bounds each picker so the span never exceeds the limit; no date after today. */
function customLimits(field: string, from: string, to: string) {
  const today = shanghaiDay.format(new Date());
  if (field === "from") return { max: to || today, ...(to ? { min: shiftDay(to, 1 - MAX_CUSTOM_DAYS) } : {}) };
  const latest = from ? shiftDay(from, MAX_CUSTOM_DAYS - 1) : today;
  return { max: latest < today ? latest : today, ...(from ? { min: from } : {}) };
}
export function Analytics() {
  const { token, profile, target } = useAdmin();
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
  const [loadedData, setData] = useState<Row>({}),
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
    params.set("push_limit", query.push_limit || String(defaultTablePageSize));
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
    // Custom ranges are Shanghai natural days, end inclusive; the server applies the same rule.
    const from = customDay(query.from), to = customDay(query.to);
    if (!from || !to || to < from)
      validation = "请选择有效的起止日期，结束日期不能早于开始日期。";
    else if (daysBetween(from, to) + 1 > MAX_CUSTOM_DAYS)
      validation = `自定义时间范围最多 ${MAX_CUSTOM_DAYS} 天，请缩短起止日期。`;
    else {
      params.set("from", from);
      params.set("to", to);
    }
  }
  const key = params.toString();
  const snapshotKey = JSON.stringify([getActiveTarget().id, getTargetEpoch(), token, key]);
  const [dataKey, setDataKey] = useState("");
  const data = dataKey === snapshotKey ? loadedData : view === 'push' ? pushSnapshots.get(snapshotKey) ?? {} : {};

  const localOnlinePreview = import.meta.env.DEV && import.meta.env.VITE_LOCAL_ANALYTICS_PREVIEW === "1"
    && ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname) && window.location.port === "5175"
    && target.version === "v1" && profile.role === "superadmin" && view === "overview" && !query.tenant_id;
  useEffect(() => {
    setDataKey(snapshotKey);
    setData(view === 'push' ? pushSnapshots.get(snapshotKey) ?? {} : {});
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
      const started = readSnapshotGeneration();
      try {
        const r = await adminRequest(token, "product/dashboard?" + key);
        if (active && n === epoch.current) {
          if (view === "realtime" && r.sample_status) pollMs = 60_000;
          else if (r.refresh_interval_minutes) {
            const due = Date.parse(str(r.refreshed_at)) + Number(r.refresh_interval_minutes) * 60_000;
            pollMs = Math.max(15_000, due - Date.now() + 5_000);
          }
          if (view === "push") pushSnapshots.set(snapshotKey, r, started);
          setData(r);
          setSelected([]);
          if (localOnlinePreview && needsLocalOnlinePreview(r)) {
            const previewParams = new URLSearchParams(key);
            previewParams.set("tenant_id", localOnlinePreviewTenant);
            // Optional local presentation only. A missing fixture or failed preview
            // read must leave the successful real platform report visible.
            void adminRequest(token, "product/dashboard?" + previewParams).then(fixture => {
              if (active && n === epoch.current) setData(withLocalOnlinePreview(r, fixture));
            }).catch(() => { /* The real report already loaded successfully. */ });
          }
        }
      } catch (e) {
        if (active && n === epoch.current) {
          pushSnapshots.delete(snapshotKey);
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
  }, [token, key, validation, version, view, localOnlinePreview]);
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
                <Fragment key={k}>
                  <DatePicker label={k === "from" ? "开始日期" : "结束日期"} value={customDay(v)}
                    {...customLimits(k, customDay(draft.from), customDay(draft.to))}
                    onChange={value => setDraft({ ...draft, [k]: value })} />
                  {k === "to" && <p className="self-center text-xs text-muted-foreground">按北京时间自然日统计，含结束日，最多 {MAX_CUSTOM_DAYS} 天。</p>}
                </Fragment>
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
      {view === "realtime" && <RealtimeView data={data} chartKey={key} />}
      {view === "features" && <FeaturesView {...{data, range, query, setQuery, detail, featureLabels, featureSort, detailPanel}} chartKey={key} />}
      {view === "users" && <UsersView data={data} chartKey={key} range={range} detailPanel={detailPanel} />}
      {view === "works" && <WorksCharts key={key} works={workRows} />}
      <ContentHeat enabled={view === "overview"}>
      {["overview", "works", "push"].includes(view) && <WorksPanel {...{view, data, works, workSort, setWorkSort, activeSort, changeWorkSort, selected, setSelected, loading, query, setQuery, pushOffset, setDetail, setSpec}} />}
      {view === "overview" && data.authors_top && <TopLists data={data} cardSort={cardSort} setDetail={setDetail} />}
      </ContentHeat>
      {view === "overview" && data.alerts !== undefined && <Section id="overview-alerts" title="业务异常统计">{detailPanel("alerts")}</Section>}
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
          ) : 'views' in detail && 'uses' in detail ? <>
            <MetricCards items={[["浏览量", detail.views == null ? "未采集" : str(detail.views)], ["使用量", detail.uses == null ? "未采集" : str(detail.uses)]]} />
            <p className="text-sm text-muted-foreground">所选周期内成功记录的浏览次数及有效用户对话消息数。浏览量不去重，未采集的历史浏览不回填。</p>
          </> : <WorkMetrics work={detail} />}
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

