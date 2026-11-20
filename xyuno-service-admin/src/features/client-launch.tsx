import { useEffect, useRef, useState } from 'react'
import { useSession } from '@/api/session'
import { Button } from '@/components/ui/button'
import { TableText } from '@/components/ui/table'

export function ClientLaunch({device}:{device:string}){
  const {platform,bootstrap}=useSession()
  const [notice,setNotice]=useState(''),[waiting,setWaiting]=useState(false)
  const cleanup=useRef<()=>void>(()=>{})
  useEffect(()=>()=>cleanup.current(),[])
  function launch(){
    if(!platform||waiting)return
    const address=bootstrap?.client_url
    let url:URL
    try{
      url=new URL(address||'/client/',location.href)
      if(!address)url.port='18081'
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error()
    }catch{setNotice('测试客户端地址无效');return}
    const launch=crypto.randomUUID()
    url.hash=new URLSearchParams({launch,from:location.origin}).toString()
    const popup=window.open(url.href,'_blank')
    if(!popup){setNotice('请允许打开测试客户端窗口');return}
    let key='',ready=false,active=true
    const send=()=>{if(active&&ready&&key&&!popup.closed)popup.postMessage({type:'lingxin.client.prefill',launch,sk:key},url.origin)}
    const receive=(event:MessageEvent)=>{
      if(event.source!==popup||event.origin!==url.origin||event.data?.launch!==launch)return
      if(event.data.type==='lingxin.client.ready'){ready=true;send()}
      if(event.data.type==='lingxin.client.filled'){cleanup.current();setWaiting(false);setNotice('客户端已填入 SK')}
    }
    const timer=window.setTimeout(()=>{cleanup.current();setWaiting(false);setNotice('客户端确认超时，请检查测试窗口。')},30000)
    cleanup.current=()=>{active=false;key='';clearTimeout(timer);window.removeEventListener('message',receive)}
    window.addEventListener('message',receive);setWaiting(true);setNotice('')
    void platform.request('/access',{action:'reveal_device_key',device_id:device}).then(result=>{
      if(!active)return
      if(typeof result.issued_sk!=='string'||!result.issued_sk.startsWith('sk-'))throw Error('未取得此设备的 SK')
      key=result.issued_sk;send()
    }).catch(e=>{if(active){cleanup.current();popup.close();setWaiting(false);setNotice(e.message)}})
  }
  return <><Button size="sm" variant="ghost" disabled={waiting} onClick={launch}>测试客户端</Button>{notice&&<span role="status" className="self-center text-xs"><TableText>{notice}</TableText></span>}</>
}
