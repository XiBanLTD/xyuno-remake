import { AppliedFilters, type AppliedFilterItem } from "../../shared/lists/applied-filters";
import { FilterBar } from "../../shared/lists/filter-bar";
import { FailureEvents } from "./failure-events";
import { RequestNotification } from "@/live/shared/lists/request-notification";
import { ReadSnapshots, readSnapshotGeneration } from "@xinyuzhou/admin-ui";
import { getActiveTarget, getTargetEpoch } from "../../infra/target";
import { ListReadState, ListState } from "../../shared/lists/list-layout";
import { type TableSort } from "@xinyuzhou/admin-ui";
import { useReportSort, sortReport } from "../../shared/lists/report-sort";
import { defaultTablePageSize, FilterField } from "@xinyuzhou/admin-ui";
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { Fragment, useEffect, useRef, useState } from "react";
import { WorksCharts } from "./works-charts";
import { useOverviewComparison } from "./overview-comparison";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
const pushSnapshots = new ReadSnapshots<Row>();
const views: [string, string][] = [
  ["overview", "总览"],
  ["realtime", "实时"],
  ["features", "功能"],
  ["works", "作品"],
  ["users", "用户"],
  ["push", "推流"],
];
const kindOptions: [string, string][] = [["", "全部"], ["character", "角色"], ["story", "故事"]];
const moderationOptions: [string, string][] = [["", "全部"], ["approved", "通过"], ["taken_down", "已下架"]];
const MAX_CUSTOM_DAYS = 92;
const shanghaiDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
/** Shanghai date of a query value; older links carrying instants map to their Shanghai day. */
function customDay(value?: string) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(value + "T00:00:00Z");
    return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value ? value : "";
  }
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
  const [query, patchQuery] = useQuery();
  const clearFailure = {error_code: undefined, failure_feature: undefined, failure_page: undefined, failure_from: undefined, failure_to: undefined};
  const setQuery = (patch: Record<string, string | undefined>) => {
    const parentChanged = ["view", "range", "tenant_id", "from", "to", "kind", "moderation_status", "tag", "author"].some(key => key in patch && patch[key] !== query[key]);
    return patchQuery({... (parentChanged ? clearFailure : {}), ...patch});
  };
  const view = query.view || "overview",
    range = query.range || (view === "overview" ? "30d" : "24h");
  const isCustomRange = range === "custom";
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(isCustomRange);
  const [customDraft, setCustomDraft] = useState(false);
  useEffect(() => { setFiltersOpen(isCustomRange); }, [isCustomRange]);
  const appliedFilterCount = ["tenant_id", "kind", "moderation_status", "tag", "author", ...(view === "push" ? ["push_q"] : [])]
    .filter(field => query[field]).length;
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
  const [loadedData, setData] = useState<Row | undefined>(),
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
  const result = dataKey === snapshotKey ? loadedData : view === "push" ? pushSnapshots.get(snapshotKey) : undefined;
  const hasData = result !== undefined;
  const data = result ?? {};

  useEffect(() => {
    setDataKey(snapshotKey);
    setData(view === 'push' ? pushSnapshots.get(snapshotKey) : undefined);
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

        }
      } catch (e) {
        if (active && n === epoch.current) {
          pushSnapshots.delete(snapshotKey);
          if ([401,403].includes((e as {status:number}).status)) setData(undefined);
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
  const previousQuery = useRef(query);
  useEffect(() => {
    const previous = previousQuery.current;
    setDraft(current => {
      let next = current;
      for (const field of Object.keys(current) as (keyof typeof current)[]) {
        if (previous[field] !== query[field]) next = { ...next, [field]: query[field] || "" };
      }
      return next;
    });
    previousQuery.current = query;
  }, [query]);
  function removeFilter(fields: (keyof typeof draft)[], custom = false) {
    setDraft(current => ({ ...current, ...Object.fromEntries(fields.map(field => [field, ""])) }));
    setQuery({ ...Object.fromEntries(fields.map(field => [field, undefined])), push_page: undefined,
      ...(custom ? { range: view === "overview" ? "30d" : "24h" } : {}) });
  }
  function resetFilters() {
    setCustomDraft(false);
    removeFilter(Object.keys(draft) as (keyof typeof draft)[], isCustomRange);
  }
  const filterLabels: Partial<Record<keyof typeof draft, string>> = {
    tenant_id: "租户", kind: "作品类型", moderation_status: "审核状态", tag: "标签", author: "作者 / 账号 ID", push_q: "搜索作品",
  };
  const appliedFilters: AppliedFilterItem[] = (Object.keys(filterLabels) as (keyof typeof draft)[])
    .filter(field => query[field] && (field !== "push_q" || view === "push"))
    .map(field => ({ key: field, label: filterLabels[field]!, value: ["kind", "moderation_status"].includes(field) ? (field === "kind" ? kindOptions : moderationOptions).find(([value]) => value === query[field])?.[1] || query[field] : query[field], onRemove: () => removeFilter([field]) }));
  if (isCustomRange && !validation) appliedFilters.push({ key: "dates", label: "时间范围", value: `${customDay(query.from)} 至 ${customDay(query.to)}`, onRemove: () => removeFilter(["from", "to"], true) });
  const filterCount = appliedFilters.length;
  const hasFilters = appliedFilterCount > 0;
  const hasHeat = ["works", "works_top", "authors_top", "genres_top", "cards_top", "cards_top_by_usage"].some(field => rows(data[field]).length > 0);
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
          <Button ref={filterTrigger} type="button" variant="outline" size="sm" aria-expanded={filtersOpen}
            aria-controls="analytics-filters" onClick={() => setFiltersOpen(open => !open)}>
            筛选{filterCount > 0 && ` · ${filterCount}`}
          </Button>
          <div className="inline-flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => refresh(v => v + 1)}>{view === "push" ? "刷新" : "读取最新数据"}</Button>
            {data.refreshed_at && <RefreshTime timestamp={str(data.refreshed_at)} interval={str(data.refresh_interval_minutes)} />}
          </div>
        </div>
      </div>
      <AppliedFilters items={appliedFilters} onClear={filtersOpen ? undefined : resetFilters} focusOnEmpty={() => filterTrigger.current?.focus()} />
      <div id="analytics-filters" hidden={!filtersOpen}>
        <FilterBar
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ ...draft, ...(customDraft ? { range: "custom" } : {}), push_page: undefined });
            setCustomDraft(false);
          }}
        >
          <Choice
            inline
            label="时间范围"
            value={customDraft ? "custom" : range}
            options={[
              ["24h", "24 小时"],
              ["3d", "3 天"],
              ["7d", "7 天"],
              ["15d", "15 天"],
              ["30d", "30 天"],
              ["90d", "90 天"],
              ["custom", "自定义"],
            ]}
            onChange={(v) => {
              // Custom dates take effect on 应用筛选, so an empty range never replaces the board.
              if (v === "custom" && !isCustomRange) { setCustomDraft(true); return; }
              setCustomDraft(false);
              setQuery({ range: v, push_page: undefined });
            }}
          />
          {Object.entries(draft)
            .filter(
              ([k]) =>
                !(["from", "to"].includes(k) && range !== "custom" && !customDraft) &&
                !(k === "push_q" && view !== "push"),
            )
            .map(([k, v]) =>
              k === "kind" || k === "moderation_status" ? (
                <Choice
                  inline
                  key={k}
                  label={k === "kind" ? "作品类型" : "审核状态"}
                  value={v}
                  options={k === "kind" ? kindOptions : moderationOptions}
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
              onClick={resetFilters}
            >
              重置筛选
            </Button>
          </div>
        </FilterBar>
      </div>
      <TabsContent value={view} className="grid min-w-0 gap-4">
      {validation ? <RequestNotification message={validation} /> : <ListReadState loading={loading} error={error} retained={hasData} retry={() => refresh(v => v + 1)} label="数据看板" />}
      {!validation && hasData && <>
      <RequestNotification message={comparison.error} title="前期统计读取失败" />
      <RequestNotification message={data.snapshot_stale === true ? "统计快照已超过更新周期，仍显示上次汇总。" : undefined} tone="warning" />
      <RequestNotification message={view === "realtime" && data.sample_status === "stale" ? "采样延迟，仅显示最后一次读数。" : undefined} tone="warning" />
      {view === "realtime" && data.sample_status && data.sample_status !== "stale" && <p className="text-sm text-muted-foreground">
        {data.sample_status === "missing" ? "所选范围暂无可核实的在线和任务采样。" : `最近采样 · ${new Date(str(data.sampled_at)).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai",hour12:false})}`}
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
      {view === "works" && workRows.length > 0 && <WorksCharts key={key} works={workRows} />}
      <ContentHeat enabled={view === "overview"}>
      {view === "overview" && !hasHeat && <ListState compact title={hasFilters ? "没有符合筛选条件的内容热度记录" : "所选时段暂无内容热度记录"} />}
      {(view !== "overview" || workRows.length > 0) && ["overview", "works", "push"].includes(view) && <WorksPanel {...{view, data, works, workSort, setWorkSort, activeSort, changeWorkSort, selected, setSelected, loading, setQuery, pushOffset, setDetail, setSpec, hasFilters}} />}
      {view === "overview" && hasHeat && <TopLists data={data} cardSort={cardSort} setDetail={setDetail} />}
      </ContentHeat>
      {view === "push" && detailPanel("audits")}
      {((view === "overview" && data.alerts !== undefined) || (view === "realtime" && data.errors !== undefined)) && <section id={view === "overview" ? "overview-alerts" : "realtime-errors"}>
        <Card className="py-4"><CardContent>
          <FailureReasons title="所选时段业务异常" items={rows(view === "overview" ? data.alerts : data.errors)} onDetail={row => setQuery({error_code: str(row.error_code), failure_page: undefined, failure_feature: undefined, failure_from: str((data.period as Row)?.from), failure_to: str((data.period as Row)?.to)})} />
        </CardContent></Card>
      </section>}
      </>}
      </TabsContent>
      {query.error_code && <FailureEvents filters={query} range={range} period={data.period as Row | undefined} onPageChange={page => setQuery({failure_page:String(page)})} onClose={() => setQuery(clearFailure)} />}
      {detail && !query.error_code && (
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
              <section><FailureReasons title="业务异常" items={rows(detail.failure_reasons)} onDetail={row => setQuery({error_code:str(row.error_code), failure_feature:str(detail.feature), failure_page:undefined, failure_from:str((data.period as Row)?.from), failure_to:str((data.period as Row)?.to)})} /></section>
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

