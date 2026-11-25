import { Checkbox } from '@/components/ui/checkbox';
import { MetricHelp } from "./metric-help";
import { ReportTable } from "./report-table";
import { type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { defaultTablePageSize, PagePicker } from "@xinyuzhou/admin-ui";
import { PageSelectionCheckbox } from "./page-selection-checkbox";
import { TableText } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { str, type Row } from "./api";
import { useQuery } from "./pages";
import { Choice } from "./components";
import { formSpec, type FormSpec } from "./forms";
import { labels, Panel, WorkTrend } from "./dashboard-parts";
type SetQuery = ReturnType<typeof useQuery>[1];
export function WorksPanel({ view, data, works, workSort, setWorkSort, activeSort, changeWorkSort, selected, setSelected, loading, query, setQuery, pushOffset, setDetail, setSpec }: {
  view: string; data: Row; works: Row[]; workSort: TableSort; setWorkSort: (sort: TableSort) => void; activeSort: TableSort;
  changeWorkSort: (sort: TableSort) => void; selected: string[]; setSelected: (ids: string[] | ((prev: string[]) => string[])) => void;
  loading: boolean; query: Record<string, string>; setQuery: SetQuery; pushOffset: number | undefined;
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
  );
}
