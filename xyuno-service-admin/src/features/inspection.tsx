import { defaultTablePageSize, DeferredLoading } from "@xinyuzhou/admin-ui";
import { ListPagination } from "@xinyuzhou/admin-ui"
import { reportRequestError } from "@xinyuzhou/admin-ui/admin"
import { useState, useEffect } from 'react'
import { useSession } from '@/api/session'
import { display, redact, type RecordValue } from '@/api/client'
import { GuardedDialog } from '@/components/shared/dialog'
import { Button } from '@/components/ui/button'
import { Card,CardContent } from '@/components/ui/card'

export function ActivityDetail({kind,id,onClose}:{kind:string;id:string;onClose:()=>void}){
  const {platform}=useSession(),[offset,setOffset]=useState(0),[data,setData]=useState<RecordValue|null>(null),[error,setError]=useState('')
  useEffect(()=>{
    const abort=new AbortController();setData(null);setError('')
    platform?.request('/access/detail?'+new URLSearchParams({kind,id,offset:String(offset)}),undefined,abort.signal).then(setData).catch(e=>{if(!abort.signal.aborted)reportRequestError(e, setError)})
    return ()=>abort.abort()
  },[platform,kind,id,offset])
  return <GuardedDialog title={kind==='account'?'账号与操作记录':'SK 与操作记录'} description={id} onClose={onClose} wide>
    {error?<p role="alert">{error}</p>:!data?<DeferredLoading><p>正在读取…</p></DeferredLoading>:<>
    <dl className="dialog-fields">{Object.entries(redact(data.item??{}) as RecordValue).map(([k,v])=><div key={k}><dt>{k}</dt><dd className="break-all">{display(v)}</dd></div>)}</dl>
    <h3 className="font-semibold">相关操作与请求</h3>{Array.isArray(data.items)&&data.items.length?data.items.map((r,i)=><div key={i} className="rounded border p-3 text-sm">{[r.created_at,r.actor_id,r.action,r.target,r.status,r.result?.message].filter(Boolean).join(' · ')}</div>):<p>暂无相关记录</p>}</>}
    <ListPagination page={offset / defaultTablePageSize + 1} pageSize={defaultTablePageSize} count={Array.isArray(data?.items) ? data.items.length : undefined}
      loading={!data} summary="每页固定 10 条" hasPrevious={offset > 0} hasNext={!!data?.has_more && offset < 1000000}
      lastAvailable={Math.floor(1000000 / defaultTablePageSize) + 1} onPageChange={page => setOffset((page - 1) * defaultTablePageSize)}
      onPrevious={() => setOffset(value => value - defaultTablePageSize)} onNext={() => setOffset(value => value + defaultTablePageSize)} />
  </GuardedDialog>
}

export function Guide({refresh,onBusy}:{refresh:number;onBusy:(busy:boolean)=>void}){
  const {platform,preview}=useSession(),[doc,setDoc]=useState(''),[error,setError]=useState('')
  useEffect(()=>{
    setDoc('')
  },[platform])
  useEffect(()=>{
    const abort=new AbortController();setError('');onBusy(Boolean(platform))
    platform?.request<string>('/developer/guide',undefined,abort.signal,{format:'html'}).then(source=>{
      if(abort.signal.aborted)return
      const parsed=new DOMParser().parseFromString(source,'text/html'),guide=parsed.querySelector('#guide-document')
      if(!guide)throw Error('服务返回的接入文档格式无法识别。')
      // Rebuild from a small, inert vocabulary. Preserve section navigation inside the frame.
      const allowed=new Set('MAIN ARTICLE DIV H1 H2 H3 H4 P SPAN SMALL STRONG EM B I CODE PRE SECTION UL OL LI NAV A TABLE THEAD TBODY TR TH TD BR DL DT DD'.split(' '))
      const clean=(node:Node):Node=>{
        if(node.nodeType===3)return document.createTextNode(node.textContent??'')
        if(!(node instanceof Element)||['SCRIPT','STYLE'].includes(node.tagName))return document.createTextNode('')
        const element=document.createElement(allowed.has(node.tagName)?node.tagName:'div')
        if(node.id)element.id=node.id
        const href=node.getAttribute('href');if(node.tagName==='A'&&href?.startsWith('#'))element.setAttribute('href',href)
        for(const child of node.childNodes)element.append(clean(child))
        return element
      }
      setDoc('<meta charset="utf-8"><style>:root{color-scheme:light dark}body{font:15px/1.8 system-ui;padding:12px;color:CanvasText}article{margin-bottom:2rem}td,th{padding:6px;border:1px solid color-mix(in srgb,CanvasText 20%,transparent)}table{border-collapse:collapse}pre{white-space:pre-wrap}a{margin-right:12px}</style>'+(clean(guide) as HTMLElement).outerHTML)
    }).catch(e=>{if(!abort.signal.aborted){if([401,403].includes(e.status))setDoc('');reportRequestError(e, setError)}}).finally(()=>{if(!abort.signal.aborted)onBusy(false)})
    return()=>abort.abort()
  },[platform,refresh,onBusy])
  return <Card><CardContent>{doc && error && <p role="alert">{error}</p>}{doc?<iframe title="架构与接入文档" sandbox="" srcDoc={doc} className="h-[70vh] w-full rounded bg-card"/>:<p role={error?'alert':'status'}>{preview?'登录后读取服务端接入文档':error||<DeferredLoading>正在读取接入文档…</DeferredLoading>}</p>}</CardContent></Card>
}
