import { useClientList } from '@/api/list-read'
import { useState } from 'react'
import { useSession } from '@/api/session'
import { display, type RecordValue } from '@/api/client'
import { GuardedDialog } from '@/components/shared/dialog'
import { Button } from '@/components/ui/button'

export function RelatedDevices({app}:{app:RecordValue}){
  const {platform}=useSession(),[open,setOpen]=useState(false)
  const read=useClientList(platform,'/licenses',0,open,async signal=>{
    const data=await platform!.request('/licenses',undefined,signal)
    if(!Array.isArray(data.items))throw Error('设备快照缺少清单。')
    return data
  })
  const rows=Array.isArray(read.data?.items)?read.data.items as RecordValue[]:undefined
  const configured=new Set(Array.isArray(app.configured_sns)?app.configured_sns:[])
  const sns=new Set([...configured,...(Array.isArray(app.accessible_sns)?app.accessible_sns:[])])
  const bySN=new Map(rows?.map(r=>[r.sn,r]))
  return <><Button size="sm" variant="ghost" onClick={()=>setOpen(true)}>设备清单</Button>{open&&<GuardedDialog title="应用设备清单" description={display(app.name)+' · '+display(app.ai_app_code)} onClose={()=>setOpen(false)} wide>
    <p className="text-sm">已配置 {configured.size} 台 · 云端可访问 {display(app.accessible_device_count)} 台</p>
    {!sns.size&&<p>暂无关联设备。</p>}{[...sns].map(sn=>{
      const r=bySN.get(sn)
      return <div key={sn} className="grid gap-1 rounded border p-3 text-sm"><strong>{sn} · {configured.has(sn)?'已配置':'仅可访问'}</strong><p>授权 {display(r?.status)} · 业务状态 {display(r?.biz_status)} · 正式到期 {display(r?.formal_expired_time)}</p></div>
    })}</GuardedDialog>}</>
}
