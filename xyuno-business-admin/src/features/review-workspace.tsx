import { useState } from 'react'
import type { Module, RecordData } from '@/mock/schema'
import { useMock } from '@/mock/store'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card'
import { Select,SelectTrigger,SelectValue,SelectContent,SelectItem } from '@/components/ui/select'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Badge as Tag } from '@/components/ui/badge'
import { Badge, Empty, PageHeading } from '@/components/shared/ui'
import { RecordDialog, canRunAction } from './record-dialog'

// Queue uses upstream Chats list structure; detail uses upstream Card components.
export function ReviewWorkspace({module}:{module:Module}){
 const {db}=useMock();const [q,setQ]=useState('');const [status,setStatus]=useState('待审核');const [active,setActive]=useState<string|null>(null);const [dialog,setDialog]=useState<{action:string;row:RecordData}|null>(null)
 const filtered=db.reviews.filter(r=>(status==='全部'||r.status===status)&&Object.values(r).some(v=>v.includes(q)));const row=filtered.find(r=>r.id===active)||filtered[0]
 return <><PageHeading title={module.title} description={module.description}/><div className="flex flex-wrap gap-2"><Input className="h-8 w-52 min-w-0 max-w-full" placeholder="筛选作品…" value={q} onChange={e=>setQ(e.target.value)}/><Select value={status} onValueChange={setStatus}><SelectTrigger className="h-8 w-36"><SelectValue/></SelectTrigger><SelectContent>{['全部','待审核','已通过','已驳回'].map(s=><SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent></Select></div><section className="flex flex-col gap-6 sm:flex-row"><ScrollArea className="h-64 w-full shrink-0 sm:h-[calc(100svh-15rem)] sm:w-56 lg:w-72 2xl:w-80">{filtered.length?filtered.map(item=><div key={item.id}><button className={cn('group flex w-full rounded-md px-2 py-2 text-start text-sm hover:bg-accent hover:text-accent-foreground',row?.id===item.id&&'bg-muted')} onClick={()=>setActive(item.id)}><div className="flex gap-2"><Avatar><AvatarFallback>{item.name.slice(0,1)}</AvatarFallback></Avatar><div className="space-y-1"><span className="font-medium">{item.name}</span><span className="line-clamp-2 text-muted-foreground">{item.author} · {item.type}</span><Badge>{item.status}</Badge></div></div></button><Separator className="my-1"/></div>):<Empty onReset={()=>{setQ('');setStatus('全部')}}/>}</ScrollArea>{row&&<Card className="min-w-0 flex-1"><CardHeader><div className="flex items-start justify-between gap-4"><div className="space-y-2"><CardTitle>{row.name}</CardTitle><CardDescription>{row.author} · {row.date}</CardDescription></div><Badge>{row.status}</Badge></div></CardHeader><CardContent className="space-y-6"><div className="flex flex-wrap gap-2">{[...row.tags.split(' / '),row.rating].map(tag=><Tag key={tag} variant="outline">{tag}</Tag>)}</div><Separator/><section className="space-y-2"><h3 className="text-sm font-medium">作品简介</h3><p className="text-sm leading-relaxed text-muted-foreground">{row.summary}</p></section><section className="space-y-2"><h3 className="text-sm font-medium">开场白</h3><p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">{row.opening}</p></section><p className="text-xs text-muted-foreground">{row.id}</p></CardContent><CardFooter className="justify-end gap-2">{module.actions?.map(action=><Button key={action} disabled={!canRunAction(action,row)} variant={action==='驳回'?'outline':'default'} onClick={()=>setDialog({action,row})}>{action}</Button>)}</CardFooter></Card>}</section>{dialog&&<RecordDialog module={module} row={dialog.row} action={dialog.action} onClose={()=>setDialog(null)} onDone={()=>{const next=filtered.find(r=>r.id!==dialog.row.id&&r.status==='待审核');setActive(next?.id||null)}}/>}</>
}
