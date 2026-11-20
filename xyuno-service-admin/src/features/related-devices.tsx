import { useEffect, useState } from 'react'
import { useSession } from '@/api/session'
import { display, type RecordValue } from '@/api/client'
import { GuardedDialog } from '@/components/shared/dialog'
import { Button } from '@/components/ui/button'

export function RelatedDevices({app}:{app:RecordValue}){
  const {platform}=useSession(),[open,setOpen]=useState(false),[rows,setRows]=useState<RecordValue[]>(),[error,setError]=useState('')
  useEffect(()=>{
    if(!open||!platform)return
    const abort=new AbortController();setRows(undefined);setError('')
    platform.request('/licenses',undefined,abort.signal).then(r=>{
      if(!Array.isArray(r.items))throw Error('设备快照缺少清单。')
      setRows(r.items)
    }).catch(e=>{if(!abort.signal.aborted)setError(e.message)})
    return ()=>abort.abort()
  },[open,platform])
  const configured=new Set(Array.isArray(app.configured_sns)?app.configured_sns:[])
  const sns=new Set([...configured,...(Array.isArray(app.accessible_sns)?app.accessible_sns:[])])
  const bySN=new Map(rows?.map(r=>[r.sn,r]))
  return <><Button size="sm" variant="ghost" onClick={()=>setOpen(true)}>设备清单</Button>{open&&<GuardedDialog title="应用设备清单" description={display(app.name)+' · '+display(app.ai_app_code)} onClose={()=>setOpen(false)} wide>
    <p className="text-sm">已配置 {configured.size} 台 · 云端可访问 {display(app.accessible_device_count)} 台</p>
    {error&&<p role="alert">{error}</p>}{!sns.size&&<p>暂无关联设备。</p>}{[...sns].map(sn=>{
      const r=bySN.get(sn)
      return <div key={sn} className="grid gap-1 rounded border p-3 text-sm"><strong>{sn} · {configured.has(sn)?'已配置':'仅可访问'}</strong><p>授权 {display(r?.status)} · 业务状态 {display(r?.biz_status)} · 正式到期 {display(r?.formal_expired_time)}</p></div>
    })}</GuardedDialog>}</>
}
