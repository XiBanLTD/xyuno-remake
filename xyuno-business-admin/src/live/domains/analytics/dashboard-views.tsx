import { ListState } from "../../shared/lists/list-layout";
import { MetricHelp } from "../../shared/metrics/metric-help";
import { ReportTable } from "../../shared/lists/report-table";
import { type DataColumn } from "@xinyuzhou/admin-ui";
import { useReportSort, sortReport } from "../../shared/lists/report-sort";
import { useState, type ReactNode } from "react";
import { DashboardTrend, featureTrendSeries } from "./dashboard-trend";
import { Button } from "@/components/ui/button";
import { rows, str, type Row } from "../../infra/api";
import { useQuery } from "../../infra/query";
import { MetricCards, percent } from "./dashboard-details";
import { labels, Panel, Section, HeatRanking } from "./dashboard-parts";
type Detail = (kind: string) => ReactNode;
type SetQuery = ReturnType<typeof useQuery>[1];
export function RealtimeView({ data, chartKey: key }: { data: Row; chartKey: string }) {
  return <>
        <Section id="realtime-trend" title="在线趋势">
            <DashboardTrend panel title="报表快照内的近 60 分钟在线曲线" key={key} items={rows(data.series)} fields={["logged_in_count", "guest_count", "active_sessions"]}
              periodField="captured_at" seriesLabels={labels} units={{logged_in_count:"人",guest_count:"人",active_sessions:"个"}}
              description="每个时间点显示采样时在线的用户、游客和活跃会话数。" />
        </Section>
        </>;
}
export function FeaturesView({ data, chartKey: key, range, query, setQuery, detail, featureLabels, featureSort, detailPanel }: {
  data: Row; chartKey: string; range: string; query: Record<string, string>; setQuery: SetQuery; detail: Row | undefined;
  featureLabels: Record<string, string>; featureSort: ReturnType<typeof useReportSort>; detailPanel: Detail;
}) {
  return (
        <>
          {query.feature && data.features && !detail && <p role="status" className="text-sm text-muted-foreground">
            所选范围内没有该功能的调用记录。<Button variant="link" onClick={() => setQuery({feature:undefined})}>清除选择</Button>
          </p>}
          <Section id="features-trend" title="调用趋势">
            <DashboardTrend panel title="功能趋势" key={key} {...featureTrendSeries(rows(data.trends))} periodField="bucket" seriesLabels={featureLabels}
              units="次" bar={range === "7d"} description={`按${range === "24h" ? "小时" : ["30d","7d"].includes(range) ? "日" : "周"}汇总各功能调用次数，横轴为各时段起点。`} />
          {detailPanel("heatmap")}
          </Section>
          <Section id="features-usage" title="使用明细">
          <Panel title="功能使用">
            {!rows(data.features).length ? <ListState compact title="所选时段暂无功能使用记录" /> : <ReportTable<Row> id="dashboard-features" label="功能使用" sort={featureSort}
              rows={sortReport(rows(data.features),featureSort.value,["calls","users","cancelled"])}
              rowKey={r=>str(r.feature)} empty="所选时段暂无功能使用记录" columns={[
                {id:"label",header:"功能",sortable:true,cell:r=>str(r.label || r.feature)},
                ...[["calls","次数"],["users","人数"],["cancelled","取消"]].map(([id,header]):DataColumn<Row>=>({
                  id,header,headerAccessory:<MetricHelp label={header}/>,sortable:true,align:"end",cell:r=>str(r[id]),
                })),
                {id:"detail",header:"详情",cell:r=><Button variant="link" onClick={()=>setQuery({feature:str(r.feature)})}>功能明细</Button>},
              ]}/>}
          </Panel>
          </Section>
        </>
  );
}
export function UsersView({ data, chartKey: key, range, detailPanel }: { data: Row; chartKey: string; range: string; detailPanel: Detail }) {
  return (
        <>
          <Section id="users-activity" title="活跃概览">
            <MetricCards columns="@md:grid-cols-3" items={[
              ["用户粘性（DAU / MAU）", percent(data.stickiness)],
              ["周活跃用户", str(data.wau_latest) || "—"],
              ["月活跃用户", str(data.mau_latest) || "—"],
            ]} />
            <DashboardTrend panel title="DAU / WAU / MAU" key={key} periodField="day" seriesLabels={labels} units="人"
              description="日、周、月活跃用户分别统计截至当天的 1 天、7 天、30 天内有活跃记录的去重用户数。"
              items={rows(data.dau).map((r) => ({
                ...r,
                wau: rows(data.wau).find((w) => w.day === r.day)?.wau ?? null,
                mau: rows(data.mau).find((m) => m.day === r.day)?.mau ?? null,
              }))}
              fields={["dau", "wau", "mau"]}
              bar={range === "7d"}
            />
          </Section>
          {(data.sources !== undefined || data.segments !== undefined) && <Section id="users-sources" title="来源与分群">
            <div className="grid gap-4 @2xl:grid-cols-2">{detailPanel("sources")}{detailPanel("segments")}</div>
          </Section>}
          {data.cohorts !== undefined && <Section id="users-retention" title="留存">{detailPanel("cohorts")}</Section>}
        </>
  );
}
export function TopLists({ data, cardSort, setDetail }: { data: Row; cardSort: ReturnType<typeof useReportSort>; setDetail: (row: Row) => void }) {
  const [metric,setMetric] = useState<'views'|'uses'>('views');
  const cards = rows(metric === 'uses' ? data.cards_top_by_usage : data.cards_top);
  if (!["authors_top", "genres_top", "cards_top", "cards_top_by_usage"].some(field => rows(data[field]).length)) return null;
  return (
      <div className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
        {rows(data.authors_top).length > 0 && <HeatRanking title="热门作者 Top10" dimension="作者" items={rows(data.authors_top)} />}
        {rows(data.genres_top).length > 0 && <HeatRanking title="热门题材 Top10" dimension="题材" items={rows(data.genres_top)} />}
        {(Array.isArray(data.cards_top) || Array.isArray(data.cards_top_by_usage)) && <Panel title="热门卡片 Top10" actions={
          <div className="ms-auto flex flex-wrap justify-end gap-2" aria-label="热门卡片排名指标">
            <Button size="sm" variant={metric === 'views' ? 'default' : 'outline'} aria-pressed={metric === 'views'} onClick={()=>{setMetric('views');cardSort.onSort(null);}}>浏览量</Button>
            <Button size="sm" variant={metric === 'uses' ? 'default' : 'outline'} aria-pressed={metric === 'uses'} onClick={()=>{setMetric('uses');cardSort.onSort(null);}}>使用量</Button>
          </div>
        }>
          {cards.length ? <ReportTable<Row> id="dashboard-top-cards" label="热门卡片 Top10" sort={cardSort}
            rows={sortReport(cards.map((r,i)=>({...r,rank:i+1} as Row)),cardSort.value,["views","uses"])}
            rowKey={card=>str(card.id)} columns={[
              {id:"rank",header:"排名",align:"end",cell:r=>str(r.rank)},
              {id:"name",header:"角色卡",sortable:true,cell:r=><Button variant="link" className="h-auto px-0 text-start" onClick={()=>setDetail(r)}>{str(r.name)}</Button>},
              {id:"views",header:"浏览量",align:"end",sortable:true,cell:r=>r.views == null ? "未采集" : str(r.views)},
              {id:"uses",header:"使用量",align:"end",sortable:true,cell:r=>r.uses == null ? "未采集" : str(r.uses)},
            ]}/> : <ListState compact title="所选时段暂无角色卡记录" />}
        </Panel>}
      </div>
  );
}
