import type { ReactNode } from 'react'
import { Button } from '../ui/button'
import { Badge as ShadcnBadge } from '../ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
const icons = import.meta.glob<string>('../../assets/icons/*.svg', { eager: true, query: '?raw', import: 'default' })
export function Icon({name}:{name:string}) {
  const svg = icons[`../../assets/icons/${name}.svg`]
  return <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center [&>svg]:size-[18px]" dangerouslySetInnerHTML={{__html: svg ?? ''}} />
}
export function Badge({children}:{children:string}){const color=/待|处理中|草稿|暂停/.test(children)?'bg-info/10 text-info border-info/30':/驳回|停用|下架/.test(children)?'bg-destructive/10 text-destructive border-destructive/30':/通过|正常|启用|发布|结算|解决|进行中|入账/.test(children)?'bg-success/10 text-success border-success/30':'bg-muted text-muted-foreground';return <ShadcnBadge variant="outline" className={color}>{children}</ShadcnBadge>}
export function PageHeading({title,description,children}:{title:string;description:string;children?:ReactNode}){return <div className="flex flex-wrap items-end justify-between gap-2"><div><h1 className="text-2xl font-bold tracking-tight">{title}</h1><p className="text-muted-foreground">{description}</p></div><div className="flex gap-2">{children}</div></div>}
export function Empty({onReset}:{onReset?:()=>void}){return <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"><p>没有找到相关记录。</p>{onReset&&<Button variant="outline" onClick={onReset}>清除筛选</Button>}</div>}
export function StatCard({label,value,change,icon='file-chart'}:{label:string;value:string;change:string;icon?:string}){return <Card><CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2"><CardTitle className="text-sm font-medium">{label}</CardTitle><span className="text-muted-foreground"><Icon name={icon}/></span></CardHeader><CardContent><div className="text-2xl font-bold">{value}</div><p className="text-xs text-muted-foreground">{change} 较上一周期</p></CardContent></Card>}
export function Features(_props:{items:string[]}){return null}
