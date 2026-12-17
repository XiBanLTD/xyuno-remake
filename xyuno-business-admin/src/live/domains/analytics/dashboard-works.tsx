import { ListState } from "../../shared/lists/list-layout";
import { Checkbox } from '@/components/ui/checkbox';
import { MetricHelp } from "../../shared/metrics/metric-help";
import { ReportTable } from "../../shared/lists/report-table";
import { type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { defaultTablePageSize, ListPagination } from "@xinyuzhou/admin-ui";
import { PageSelectionCheckbox } from "../../shared/lists/page-selection-checkbox";
import { TableText } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { str, type Row } from "../../infra/api";
import { useQuery } from "../../infra/query";
import { Choice } from "../../shared/choice";
import { formSpec, type FormSpec } from "../../shared/operations/forms";
import { labels, Panel, WorkTrend } from "./dashboard-parts";
type SetQuery = ReturnType<typeof useQuery>[1];
export function WorksPanel({ view, data, works, workSort, setWorkSort, activeSort, changeWorkSort, selected, setSelected, loading, setQuery, pushOffset, setDetail, setSpec, hasFilters }: {
  hasFilters: boolean; view: string; data: Row; works: Row[]; workSort: TableSort; setWorkSort: (sort: TableSort) => void; activeSort: TableSort;
  changeWorkSort: (sort: TableSort) => void; selected: string[]; setSelected: (ids: string[] | ((prev: string[]) => string[])) => void;
  loading: boolean; setQuery: SetQuery; pushOffset: number | undefined;
  setDetail: (row: Row) => void; setSpec: (spec: FormSpec) => void;
}) {
  return (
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
          {!works.length ? <ListState compact title={hasFilters ? "没有符合筛选条件的作品" : "所选时段暂无作品"} description="可调整时间范围或筛选条件后查看。" /> : <ReportTable<Row> id={"dashboard-" + view} label={view === "push" ? "推流作品" : "作品表现"}
            sort={{value:activeSort,onSort:changeWorkSort}} numbered={view==="push"} offset={pushOffset}
            rows={works} rowKey={r=>str(r.id)} columns={[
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
            ]}/>}
          {view === "push" && (
            <div className="mt-4"><ListPagination page={Number(data.push_page || 1)} pageSize={Number(data.push_page_size || defaultTablePageSize)}
              total={Number(data.push_total || 0)} summary={Number(data.push_total) >= 500 ? "本次候选范围" : undefined} loading={loading}
              hasPrevious={Number(data.push_page || 1) > 1} hasNext={!!data.push_has_more}
              onPageSizeChange={size => setQuery({ push_limit: String(size), push_page: undefined })}
              onPageChange={page => setQuery({ push_page: String(page) })}
              onPrevious={() => setQuery({ push_page: String(Number(data.push_page || 1) - 1) })}
              onNext={() => setQuery({ push_page: String(Number(data.push_page || 1) + 1) })} /></div>
          )}
        </Panel>
  );
}
