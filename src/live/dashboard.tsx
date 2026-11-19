import { FilterDateTime } from "./filter-date-time";
import { ListToolbar } from "./list-toolbar";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DashboardTrend, featureTrendSeries } from "./dashboard-trend";
import { useOverviewComparison } from "./overview-comparison";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { GuardedDialog } from "@/components/shared/dialog";
import {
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
  DashboardIndicators, FailureReasons, Latencies, MetricCards, TaskSummary, WeightHistory, WorkMetrics, percent,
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
  api_success_rate: "接口成功率",
  logged_in_count: "登录在线",
  guest_count: "游客在线",
  active_sessions: "活跃会话",
  voice_playing: "声音播放",
  running_tasks: "运行中任务",
  duration_buckets: "在线时长分布",
  feature_top: "功能 Top5",
  funnel: "转化漏斗",
  alerts: "异常提醒",
  task_status: "任务状态",
  latency: "接口延迟",
  errors: "异常事件",
  heatmap: "功能 × 小时",
  sources: "新增来源",
  segments: "用户分层",
  cohorts: "留存 Cohort",
  audits: "权重变更时间线",
  online_series: "在线人数",
  features: "功能使用",
  trends: "功能趋势",
  works_top: "作品 Top10",
  works: "作品表现",
  series: "实时曲线",
  stickiness: "粘性",
  wau_latest: "WAU",
  mau_latest: "MAU",
};
function Panel({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return <section className="min-w-0 rounded-xl border bg-card text-card-foreground">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {actions}
    </header>
    <div className="min-w-0 p-4 sm:p-5">{children}</div>
  </section>;
}
export function Analytics() {
  const { token } = useAdmin();
  const [query, setQuery] = useQuery();
  const view = query.view || "overview",
    range = query.range || (view === "overview" ? "30d" : "24h");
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
    [sort, setSort] = useState("heat");
  const epoch = useRef(0);
  const params = new URLSearchParams({ view, range });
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
    let active = true;
    async function load() {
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
          setData(r);
          setSelected([]);
        }
      } catch (e) {
        if (active && n === epoch.current) setError((e as Error).message);
      } finally {
        if (active && n === epoch.current) setLoading(false);
      }
    }
    void load();
    const timer =
      view === "realtime" ? setInterval(() => void load(), 10000) : undefined;
    return () => {
      active = false;
      epoch.current++;
      clearInterval(timer);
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
  const workRows = rows(data.works || data.works_top);
  const works = view === "push" ? workRows : workRows.sort((a, b) =>
    sort === "published"
      ? str(b.published_at).localeCompare(
          str(a.published_at),
        )
      : Number(b[sort] || 0) - Number(a[sort] || 0),
  );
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
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">数据看板</h1>
      </header>
      <TabsList aria-label="数据看板视图" className="grid h-auto w-full grid-cols-6 sm:w-fit">
        {views.map(([id, name]) => <TabsTrigger key={id} value={id} className="min-w-0 px-1.5 py-1.5 sm:px-5">{name}</TabsTrigger>)}
      </TabsList>
      <TabsContent value={view} className="grid min-w-0 gap-4">
      <ListToolbar refresh={() => refresh(v => v + 1)} loading={loading} below={
      <details key={range === "custom" ? "custom" : "preset"} open={range === "custom" || undefined} className="mt-3 min-w-0 border-t pt-3">
        <summary className="cursor-pointer text-sm font-medium">时间与筛选 · {({ "24h":"24 小时", "7d":"近 7 天", "30d":"近 30 天", "90d":"近 90 天", custom:"自定义" } as Record<string,string>)[range]}</summary>
      <form
        className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] items-center gap-x-5 gap-y-3 border-t pt-4 [&>label]:grid [&>label]:min-w-0 [&>label]:grid-cols-[6.25rem_minmax(0,1fr)] [&>label]:items-center [&>label]:gap-2 [&>label>span:first-child]:whitespace-nowrap"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery({ ...draft, push_page: undefined });
        }}
      >
        <Choice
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
                key={k}
                label={k === "kind" ? "作品类型" : "审核状态"}
                value={v}
                options={k === "kind"
                  ? [["", "全部"], ["character", "角色"], ["story", "故事"]]
                  : [["", "全部"], ["approved", "通过"], ["taken_down", "已下架"]]}
                onChange={value => setDraft({ ...draft, [k]: value })}
              />
            ) : k === "from" || k === "to" ? (
              <FilterDateTime key={k} label={k === "from" ? "开始时间" : "结束时间"} value={v} onChange={value => setDraft({ ...draft, [k]: value })} />
            ) : (
              <label key={k} className="text-sm">
                <span>{{ tenant_id: "租户", tag: "标签", author: "作者 / 账号 ID", push_q: "搜索作品" }[k]}</span>
                <Input
                  type="text"
                  value={v}
                  onChange={e => setDraft({ ...draft, [k]: e.target.value })}
                />
              </label>
            )
          )}
        <div className="col-span-full flex flex-wrap items-center gap-2 border-t pt-3">
          <Button>应用筛选</Button>
          <Button
            type="button"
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
      </form></details>}>
        <PeriodSelector range={range} onChange={range => setQuery({ range, push_page: undefined })} />
      </ListToolbar>
      <p className="text-sm text-muted-foreground">
        {view === "realtime" ? "每 10 秒刷新" : "按服务端统计口径展示"} · 时间
        Asia/Shanghai · 测试账号未单独排除
      </p>
      {loading && <p role="status">正在读取…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {(data.kpis || data.online) && <DashboardIndicators view={view} data={data} comparison={comparison} />}
      {view === "overview" && !validation && data.range === range && data.kpis && <>
        <BoardCharts data={data} range={range} filters={query} comparison={comparison}/>
        <div className="grid gap-4 @2xl:grid-cols-2">{detailPanel("funnel")}{detailPanel("alerts")}</div>
      </>}
      {view === "realtime" && <>
        <div className="grid gap-4 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Panel title="近 60 分钟实时曲线">
            <DashboardTrend key={key} items={rows(data.series)} fields={["logged_in_count", "guest_count", "active_sessions"]}
              periodField="captured_at" seriesLabels={labels} units={{logged_in_count:"人",guest_count:"人",active_sessions:"个"}}
              description="每个时间点显示采样时在线的用户、游客和活跃会话数。" />
          </Panel>
          {detailPanel("task_status")}
        </div>
        <div className="grid gap-4 @2xl:grid-cols-2">{detailPanel("latency")}{detailPanel("errors")}</div>
      </>}
      {view === "features" && (
        <>
          {query.feature && data.features && !detail && <p role="status" className="text-sm text-muted-foreground">
            所选范围内没有该功能的调用记录。<Button variant="link" onClick={() => setQuery({feature:undefined})}>清除选择</Button>
          </p>}
          <Panel title="功能趋势">
            <DashboardTrend key={key} {...featureTrendSeries(rows(data.trends))} periodField="bucket" seriesLabels={featureLabels}
              units="次" bar={range === "7d"} description={`按${range === "24h" ? "小时" : ["30d","7d"].includes(range) ? "日" : "周"}汇总各功能调用次数，横轴为各时段起点。`} />
          </Panel>
          {detailPanel("heatmap")}
          <Panel title="功能使用">
            <Table>
                <TableHeader>
                  <TableRow>
                    {[
                      "功能",
                      "次数",
                      "人数",
                      "成功率",
                      "平均耗时（毫秒）",
                      "失败",
                      "取消",
                      "详情",
                    ].map((t) => (
                      <TableHead key={t}>{t}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.features && !rows(data.features).length && <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">所选时段暂无功能使用记录</TableCell></TableRow>}
                  {rows(data.features).map((r) => (
                    <TableRow key={str(r.feature)}>
                      <TableCell>{str(r.label || r.feature)}</TableCell>
                      {[
                        "calls",
                        "users",
                        "success_rate",
                        "average_ms",
                        "failures",
                        "cancelled",
                      ].map((k) => (
                        <TableCell key={k}>{k === "success_rate" ? percent(r[k]) : str(r[k])}</TableCell>
                      ))}
                      <TableCell>
                        <Button variant="link" onClick={() => setQuery({feature: str(r.feature)})}>
                          功能明细
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
          </Panel>
        </>
      )}
      {view === "users" && (
        <>
          <section aria-label="用户指标">
            <MetricCards columns="@md:grid-cols-3" items={[
              ["用户粘性（DAU / MAU）", percent(data.stickiness)],
              ["周活跃用户", str(data.wau_latest) || "—"],
              ["月活跃用户", str(data.mau_latest) || "—"],
            ]} />
          </section>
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
          <div className="grid gap-4 @2xl:grid-cols-2">{detailPanel("sources")}{detailPanel("segments")}</div>
          {detailPanel("cohorts")}
        </>
      )}
      {["overview", "works", "push"].includes(view) && (
        <Panel title={view === "push" ? "推流权重" : view === "overview" ? "作品 Top10" : "作品表现"} actions={view === "push" ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">已选 {selected.length} 个作品</span>
              <Button
                disabled={
                  !data.can_write || !selected.length || selected.length > 200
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
                  !data.can_write || !selected.length || selected.length > 200
                }
                onClick={() =>
                  setSpec(formSpec("dashboard", "撤销加精", {}, selected))
                }
              >
                撤销加精
              </Button>
              {!data.can_write && <span>当前身份只可查看</span>}
            </div>
          ) : (
            <div className="[&_label]:flex [&_label]:items-center [&_button]:w-32"><Choice
              label={view === "overview" ? "榜内排序" : "排序"}
              value={sort}
              options={[
                ["heat", "热度"],
                ["conversation_turns", "对话轮次"],
                ["likes", "点赞"],
                ["collections", "收藏"],
                ["multiplier", "权重"],
                ["published", "最新发布"],
              ]}
              onChange={setSort}
            /></div>
          )}>
          <Table className="tabular-nums">
            <TableHeader>
              <TableRow>
                {view === "push" && (
                  <TableHead>
                    <input
                      aria-label="选择全部作品"
                      type="checkbox"
                      disabled={!data.can_write}
                      checked={
                        !!works.length && selected.length === works.length
                      }
                      onChange={(e) =>
                        setSelected(
                          e.target.checked ? works.map((r) => str(r.id)) : [],
                        )
                      }
                    />
                  </TableHead>
                )}
                <TableHead>作品</TableHead>
                {["对话轮次", "点赞", "收藏", "热度", "权重", "7日走势"].map(
                  (t) => (
                    <TableHead key={t}>{t}</TableHead>
                  ),
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {(data.works || data.works_top) && !works.length && <TableRow><TableCell colSpan={view === "push" ? 8 : 7} className="py-8 text-center text-muted-foreground">暂无符合条件的作品</TableCell></TableRow>}
              {works.map((r) => (
                <TableRow key={str(r.id)}>
                  {view === "push" && (
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={"选择 " + str(r.name)}
                        disabled={!data.can_write}
                        checked={selected.includes(str(r.id))}
                        onChange={(e) =>
                          setSelected((prev) =>
                            e.target.checked
                              ? [...prev, str(r.id)]
                              : prev.filter((id) => id !== r.id),
                          )
                        }
                      />
                    </TableCell>
                  )}
                  <TableCell>
                    <Button className="h-auto max-w-72 justify-start whitespace-normal break-all px-0 text-start" variant="link" onClick={() => setDetail(r)}>
                      {str(r.name)}
                    </Button>
                  </TableCell>
                  {[
                    "conversation_turns",
                    "likes",
                    "collections",
                    "heat",
                    "multiplier",
                  ].map((k) => (
                    <TableCell key={k}>{str(r[k])}</TableCell>
                  ))}
                  <TableCell>
                    <WorkTrend work={r} onDetails={() => setDetail(r)} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {view === "push" && (
            <div className="mt-3 flex flex-wrap items-center justify-end gap-3 border-t pt-3 text-sm">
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
              <span>
                第 {str(data.push_page) || "1"} 页 / 共{" "}
                {str(data.push_total) || "0"} 个作品
              </span>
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
            </div>
          )}
        </Panel>
      )}
      {view === "push" && detailPanel("audits")}
      </TabsContent>
      {detail && (
        <GuardedDialog
          title={str(detail.name || detail.label) || "详情"}
          wide
          onClose={() => { setDetail(undefined); if (query.feature) setQuery({feature:undefined}); }}
        >
          {view === "features" ? (
            <>
              <MetricCards items={[
                ["调用次数", str(detail.calls)], ["调用人数", str(detail.users)], ["成功次数", str(detail.successes)],
                ["失败次数", str(detail.failures)], ["取消次数", str(detail.cancelled)],
                ["成功率", percent(detail.success_rate)], ["平均耗时（毫秒）", str(detail.average_ms)],
              ]} />
              <section><h3 className="mb-2 font-medium">失败原因</h3><FailureReasons items={rows(detail.failure_reasons)} /></section>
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
  if (kind === "task_status") return <TaskSummary items={items} />;
  if (kind === "latency") return <Latencies items={items} />;
  if (kind === "audits") return <WeightHistory items={items} />;
  if (!items.length) return <p className="text-muted-foreground">暂无记录</p>;
  if (
    [
      "duration_buckets",
      "feature_top",
      "funnel",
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
      <div className="grid gap-3">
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
  if (kind === "cohorts")
    return (
      <Table>
        <TableHeader>
          <TableRow>
            {["批次", "D1", "D3", "D7", "D14", "D30", "人数"].map((k) => (
              <TableHead key={k}>{k}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((r, i) => (
            <TableRow key={i}>
              <TableCell>{str(r.cohort)}</TableCell>
              {["d1_rate", "d3_rate", "d7_rate", "d14_rate", "d30_rate"].map(
                (k) => (
                  <TableCell
                    key={k}
                    style={{
                      backgroundColor: `color-mix(in srgb, var(--chart-1) ${Number(r[k] || 0) * 40}%, var(--card))`,
                    }}
                  >
                    {r[k] == null ? "—" : `${(Number(r[k]) * 100).toFixed(1)}%`}
                  </TableCell>
                ),
              )}
              <TableCell>{str(r.registered)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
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
    return <><div className="overflow-x-auto"><table className="w-full text-xs">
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
