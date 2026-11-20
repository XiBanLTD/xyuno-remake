import { useEffect, useRef, useState } from 'react'
import { AdminClient, ApiError, display, type RecordValue } from '@/api/client'
import { GuardedDialog } from '@/components/shared/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

export type Field = {key:string; label:string; kind?:'number'|'json'|'list'|'boolean'|'password'|'select'|'file'|'url'|'textarea'|'csv'; initial?:unknown; options?:string[]; optionLabels?:Record<string,string>; required?:boolean; locked?:boolean}
export type Command = {
  title:string; hint?:string; fields?:Field[]; confirm?:string; path:string; patch?:boolean
  payload:(values:RecordValue, operation:string)=>RecordValue
  proofPath?:string; poll?:string; audio?:boolean; upload?:boolean
}
function valueOf(field:Field) {
  if (field.kind==='json') return JSON.stringify(field.initial??{},null,2)
  if (field.kind==='list') return Array.isArray(field.initial)?field.initial.join('\n'):''
  if (field.kind==='boolean') return field.initial!==false
  return String(field.initial??'')
}
function parsed(fields:Field[], raw:RecordValue) {
  const v={...raw}
  for(const f of fields) {
    if(f.kind==='json') {
      const obj=JSON.parse(String(v[f.key]||'{}'))
      if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error(f.label+'须为 JSON 对象')
      v[f.key]=obj
    }
    if(f.kind==='number')v[f.key]=Number(v[f.key])
    if(f.kind==='list')v[f.key]=String(v[f.key]).split(/[\s,，]+/).filter(Boolean)
  }
  return v
}
const canonical=(v:unknown):string=>v&&typeof v==='object'&&!Array.isArray(v)?JSON.stringify(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,n])=>[k,canonical(n)])):Array.isArray(v)?JSON.stringify(v.map(canonical)):JSON.stringify(v)
export function CommandDialog({command:c,client,onClose,onSaved}:{command:Command;client:AdminClient;onClose:()=>void;onSaved:()=>void}){
  const fields=c.fields??[]
  const [initial]=useState(()=>Object.fromEntries(fields.map(f=>[f.key,valueOf(f)])))
  const [values,setValues]=useState<RecordValue>(initial),[confirmation,setConfirmation]=useState('')
  const [file,setFile]=useState<File|null>(null),[error,setError]=useState(''),[message,setMessage]=useState('')
  const [busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[done,setDone]=useState(false),[audio,setAudio]=useState('')
  const [operation]=useState(()=>crypto.randomUUID())
  const job=useRef(''), lock=useRef(false), controller=useRef(new AbortController())
  useEffect(()=>{controller.current=new AbortController();return()=>controller.current.abort()},[])
  useEffect(()=>()=>{if(audio)URL.revokeObjectURL(audio)},[audio])
  let dirty=!!file
  try {dirty ||= canonical(c.payload(parsed(fields,values),operation))!==canonical(c.payload(parsed(fields,initial),operation))}
  catch {dirty ||= canonical(initial)!==canonical(values)}
  async function submit(check=false) {
    if(lock.current||!check&&(unknown||done))return
    lock.current=true;setBusy(true);setError('')
    const signal=controller.current.signal
    let accepted=false,terminal=false
    try{
      let result:RecordValue
      if(check&&job.current)result=await client.request(c.poll+'?job_id='+encodeURIComponent(job.current),undefined,signal)
      else if(check && c.proofPath) result=await client.request(c.proofPath+encodeURIComponent(operation),undefined,signal)
      else if(check) {
        // Journal reads never replay the original mutation.
        const technical=client.base==='/control-api'
        const audit=await client.request(technical?'/actions?limit=200':'/audit',undefined,signal)
        const found=Array.isArray(audit.items)&&audit.items.find(r=>r.id===operation||r.operation_id===operation||technical&&String(r.action_id).endsWith(':'+operation))
        if(!found||!['completed','failed'].includes(found.status))throw Error('尚无已确认的操作结果，请稍后核实。')
        result=found
      } else {
        const body=c.payload(parsed(fields,values),operation)
        let path=c.path
        if(c.poll?.startsWith('/voices'))job.current=operation
        if(fields.some(f=>f.kind==='csv')) {
          if(!file || file.size>128000)throw Error('请选择 128 KB 以内的 UTF-8 CSV 账单。')
          body.csv=await file.text()
        }
        if(c.upload) {
          if(!!file===!!body.audio_file_url)throw Error('请选择音频文件或填写音频 URL，二选一。')
          if(file) {
            if(!file.size||file.size>5*1024*1024||!/[.](wav|mp3|m4a)$/i.test(file.name))throw Error('请选择 5 MiB 以内的 WAV、MP3 或 M4A 文件。')
            path='/voices/upload?'+new URLSearchParams({operation_id:operation,name:String(body.name),model:String(body.model),filename:file.name})
          }
        }
        result=await client.request(path,c.upload&&file?file:body,signal,{method:c.patch?'PATCH':'POST',idempotency:operation})
      }
      accepted=true
      let state=result.job as RecordValue|undefined
      while(state&&c.poll&&['running','queued','pending'].includes(String(state.state))){
        job.current=String(state.id);setMessage(display(state.message)+' · '+job.current)
        await new Promise(resolve=>setTimeout(resolve,1000))
        signal.throwIfAborted()
        result=await client.request(c.poll+'?job_id='+encodeURIComponent(job.current),undefined,signal)
        state=result.job as RecordValue|undefined
      }
      const outcome=String(state?.state??result.status??'completed')
      const proof=result.reconciliation as RecordValue|undefined
      setMessage(display(proof?.message??state?.message??(result.result as RecordValue)?.message??result.message??outcome))
      if(!proof&&['uncertain','running','pending_reconcile'].includes(outcome)){setUnknown(true);return}
      terminal=true;setUnknown(false);setDone(true);onSaved()
      if(c.audio&&state?.state==='completed'){
        job.current=String(state.id)
        const blob=await client.request<Blob>('/voices/preview/audio?job_id='+encodeURIComponent(job.current),undefined,signal,{format:'audio'})
        if(!signal.aborted)setAudio(URL.createObjectURL(blob))
      }
    } catch(e) {
      if(signal.aborted)return
      setError((e as Error).message)
      if((accepted&&!terminal)||(!check&&e instanceof ApiError&&e.uncertain)||check)setUnknown(true)
    } finally {lock.current=false;if(!signal.aborted)setBusy(false)}
  }
  const frozen=busy||unknown||done
  return <GuardedDialog title={c.title} description={c.hint} onClose={onClose} dirty={!done&&dirty} busy={busy||unknown}
    footer={unknown?<Button disabled={busy} onClick={()=>void submit(true)}>核实原操作</Button>:done?<Button onClick={onClose}>完成</Button>:<Button disabled={busy||!!c.confirm&&confirmation!==c.confirm} form="service-command" type="submit">{busy?'处理中…':'确认提交'}</Button>}>
    <form id="service-command" className="grid gap-3" onSubmit={e=>{e.preventDefault();void submit()}}>
      <fieldset disabled={frozen} className="grid gap-3">{fields.map(f=>{
        const set=(value:unknown)=>setValues(v=>({...v,[f.key]:value}))
        return <label key={f.key} className="grid gap-1.5 text-sm">{f.label}{f.kind==='boolean'?<input type="checkbox" checked={Boolean(values[f.key])} onChange={e=>set(e.target.checked)}/>:f.kind==='select'?<select className="rounded border bg-background p-2" value={String(values[f.key])} required={f.required} onChange={e=>set(e.target.value)}>{f.options?.map(o=><option key={o} value={o}>{f.optionLabels?.[o]??o}</option>)}</select>:(f.kind==='file'||f.kind==='csv')?<Input type="file" required={f.kind==='csv'} accept={f.kind==='csv'?'.csv':'.wav,.mp3,.m4a'} onChange={e=>setFile(e.target.files?.[0]??null)}/>:['textarea','list','json'].includes(f.kind||'')?<Textarea value={String(values[f.key])} onChange={e=>set(e.target.value)}/>:<Input readOnly={f.locked} required={f.required} type={f.kind||'text'} autoComplete="off" min={f.kind==='number'?0:undefined} value={String(values[f.key])} onChange={e=>set(e.target.value)}/>}</label>
      })}{c.confirm&&<label className="grid gap-2 text-sm">输入 {c.confirm} 确认<Input value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></label>}</fieldset>
      {message&&<p role="status" className="rounded-md bg-muted p-3 text-sm">{message}</p>}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
      {unknown&&<p className="text-sm">结果待核实。原操作编号 {operation}{job.current&&' · 任务 '+job.current}</p>}
      {audio&&<audio controls src={audio}/>}
    </form></GuardedDialog>
}
