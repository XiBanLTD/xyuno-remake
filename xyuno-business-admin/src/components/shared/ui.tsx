import type { BadgeTone } from '@xinyuzhou/admin-ui'
import type { ReactNode } from 'react'
import { Button } from '../ui/button'
import { Badge as ShadcnBadge } from '../ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
const icons = import.meta.glob<string>('../../assets/icons/*.svg', { eager: true, query: '?raw', import: 'default' })
export function Icon({name}:{name:string}) {
  const svg = icons[`../../assets/icons/${name}.svg`]
  return <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center [&>svg]:size-[18px]" dangerouslySetInnerHTML={{__html: svg ?? ''}} />
}
const statusStyles = [
  { labels: ["正常", "可用", "已启用", "已通过", "审核通过", "通过", "已完成", "已处理", "已回复", "已发布", "已上架", "已结算", "已入账", "已解决", "已生效", "已读"], color: "border-success/30 bg-success/10 text-success" },
  { labels: ["待审核", "待审", "待处理", "待领取", "待回复", "待结算", "可结算", "结果待核实", "材料不足", "待补用量", "结果待核对", "未读"], color: "border-warning/30 bg-warning/10 text-warning" },
  { labels: ["待配置流程", "未配置"], color: "border-violet-500/35 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  { labels: ["执行中", "进行中", "处理中", "已预留"], color: "border-info/30 bg-info/10 text-info" },
  { labels: ["已驳回", "审核驳回", "驳回", "失败", "执行失败", "已拒绝"], color: "border-destructive/30 bg-destructive/10 text-destructive" },
]
// Historical prototypes retain their label adapter; live pages supply a domain tone.
export function Badge({ children, tone }: { children: string; tone?: BadgeTone }) {
  const color = tone ? undefined : statusStyles.find(group => group.labels.includes(children))?.color ?? "bg-muted text-muted-foreground"
  return <ShadcnBadge variant="outline" tone={tone} className={color}>{children}</ShadcnBadge>
}
export function PageHeading({title,description,children}:{title:string;description:string;children?:ReactNode}){return <div className="flex flex-wrap items-end justify-between gap-2"><div><h1 className="text-2xl font-bold tracking-tight">{title}</h1><p className="text-muted-foreground">{description}</p></div><div className="flex gap-2">{children}</div></div>}
export function Empty({onReset}:{onReset?:()=>void}){return <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"><p>没有找到相关记录。</p>{onReset&&<Button variant="outline" onClick={onReset}>清除筛选</Button>}</div>}
export function StatCard({label,value,change,icon='file-chart'}:{label:string;value:string;change:string;icon?:string}){return <Card><CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2"><CardTitle className="text-sm font-medium">{label}</CardTitle><span className="text-muted-foreground"><Icon name={icon}/></span></CardHeader><CardContent><div className="text-2xl font-bold">{value}</div><p className="text-xs text-muted-foreground">{change} 较上一周期</p></CardContent></Card>}
export function Features(_props:{items:string[]}){return null}
