import { metricColor } from "../../shared/charts/chart-style";
import { useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { rows, str, type Row } from "../../infra/api";
import { Choice } from "../../shared/choice";
import { DashboardTrend } from "./dashboard-trend";
import { sortReport } from "../../shared/lists/report-sort";

const seriesLabels = { conversation_turns: "对话轮次", likes: "点赞", collections: "收藏" };

export function WorksCharts({ works }: { works: Row[] }) {
  const [pickedId, setPickedId] = useState("");
  const ranked = sortReport(works, { columnId: "heat", direction: "desc" }, ["heat"]);
  const top = ranked.slice(0, 10);
  const maximum = Math.max(1, ...top.map(work => Number(work.heat)));
  const selected = ranked.find(work => work.id === pickedId) ?? ranked[0];
  return <div className="grid min-w-0 gap-4 @4xl:grid-cols-2">
    <section aria-labelledby="works-heat-chart" className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="border-b px-4 py-3 sm:px-5"><h2 id="works-heat-chart" className="text-base font-semibold">作品热度 Top10</h2></header>
      <div className="grid gap-4 p-4 sm:p-5">
        <p className="text-sm text-muted-foreground">按热度比较当前筛选作品，仅比较本次查询返回的作品。选择作品可查看互动趋势。</p>
        {top.length ? <ol aria-label="作品热度排名" className="grid gap-1">
          {top.map((work, index) => <li key={str(work.id)}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" aria-pressed={selected?.id === work.id}
                  aria-label={`${index + 1}. ${str(work.name)}，热度 ${str(work.heat)}，查看互动趋势`}
                  onClick={() => setPickedId(str(work.id))}
                  className="grid w-full grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_3rem] items-center gap-3 rounded-md px-2 py-2 text-start text-sm hover:bg-muted/50 aria-pressed:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring">
                  <span className="flex min-w-0 items-center gap-2"><span className="w-4 shrink-0 text-end text-xs tabular-nums text-muted-foreground">{index + 1}</span><span className="truncate">{str(work.name)}</span></span>
                  <span aria-hidden="true" className="h-3 overflow-hidden rounded bg-muted"><span className="block h-full rounded" style={{ background: metricColor("heat"), width: Number(work.heat) / maximum * 100 + "%" }} /></span>
                  <span className="text-end tabular-nums">{str(work.heat)}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-80 break-words">{str(work.name)} · 热度 {str(work.heat)}</TooltipContent>
            </Tooltip>
          </li>)}
        </ol> : <p className="grid min-h-60 place-items-center text-sm text-muted-foreground">暂无符合条件的作品</p>}
      </div>
    </section>
    <section aria-labelledby="works-interaction-chart" className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
        <h2 id="works-interaction-chart" className="text-base font-semibold">近 7 天互动趋势</h2>
        {selected && <Choice inline label="选择作品" value={str(selected.id)} onChange={setPickedId}
          options={ranked.map(work => [str(work.id), str(work.name)])} />}
      </header>
      <div className="grid gap-4 p-4 sm:p-5">
        <p className="text-sm text-muted-foreground">固定展示近 7 天，不随上方统计周期切换。仅显示已记录日期的互动数据。</p>
        {selected && rows(selected.trend_7d).length ? <DashboardTrend key={str(selected.id)}
          items={rows(selected.trend_7d)} fields={["conversation_turns", "likes", "collections"]}
          periodField="day" seriesLabels={seriesLabels} units={{ conversation_turns: "轮", likes: "次", collections: "次" }}
          description={`${str(selected.name)}的每日对话、点赞与收藏操作次数。`} />
          : <p className="grid min-h-60 place-items-center text-sm text-muted-foreground">{selected ? "该作品近 7 天暂无互动记录" : "暂无可查看趋势的作品"}</p>}
      </div>
    </section>
  </div>;
}
