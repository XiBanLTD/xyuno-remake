import { useEffect, useRef, useState } from 'react'
import { RelatedDevices } from './related-devices'
import { useSession } from '@/api/session'
import { display, type RecordValue } from '@/api/client'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { GuardedDialog } from '@/components/shared/dialog'
import { CommandDialog, CommandFieldError, type Command, type Field } from './command-dialog'

const models=['cosyvoice-v2','cosyvoice-v1','cosyvoice-v3-flash','cosyvoice-v3-plus','cosyvoice-v3.5-plus']
const strings=(v:unknown):string[]=>Array.isArray(v)?v.map(String):[]
import {procurementActions} from './procurement-actions'
const directProviders = [
  {name:'Qwen（阿里云百炼）',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',hint:'预填北京地域地址；其他地域请使用与 API Key 匹配的兼容地址。'},
  {name:'Kimi',baseUrl:'https://api.moonshot.cn/v1',hint:'使用 Kimi 开放平台的 API Key。'},
  {name:'DeepSeek',baseUrl:'https://api.deepseek.com/v1',hint:'使用 DeepSeek 官方账户的 API Key。'},
]
function technical(id:string,row?:RecordValue,preset?:typeof directProviders[number]):Command {
  const r=row??{}
  const field=(key:string,label:string,kind?:Field['kind'],fallback?:unknown,options?:string[]):Field=>({key,label,kind,initial:r[key]??fallback,options,required:!['password','list','boolean'].includes(kind||'')})
  const fields:Field[]=id==='providers'?[
    field('name','供应商名称',undefined,preset?.name),field('base_url','服务地址','url',preset?.baseUrl),{key:'api_key',label:row?'新密钥（留空保留现有密钥）':'供应商密钥',kind:'password',required:!row},field('concurrency_limit','并发上限（0 为不限）','number',0)
  ]:id==='models'?[
    {...field('id','模型 ID'),locked:!!row},field('provider_id','供应商 ID'),field('upstream_model','上游模型名称'),field('context_tokens','上下文长度','number',32000),field('output_tokens','最大输出长度','number',2048),field('output_parameter','输出长度参数','select','max_completion_tokens',['max_completion_tokens','max_tokens']),field('allowed_tenants','授权代理商（每行一个，留空表示未授权）','list'),field('allowed_configurations','限定配置（每行一个）','list')
  ]:[field('capability_id','能力 ID'),...['tenant_id','app_id','configuration_id'].map((key,i)=>({...field(key,['租户范围','应用范围','配置范围'][i]),required:false})),field('state','状态','select','enabled',['enabled','sandbox','deferred','internal'])]
  fields.push(field('enabled','启用','boolean',true))
  const editing=!!row?.id
  return {title:preset?'接入 '+preset.name:(editing?'修改':'新增')+({providers:'供应商',models:'模型',capabilities:'能力范围'}[id]??''),hint:preset?.hint,path:'/'+id+(editing?'/'+encodeURIComponent(String(r.id)):''),patch:editing,fields,
    payload:v=>{
      const body={...v}
      if(id==='providers'&&!body.api_key)delete body.api_key
      if(id==='models'&&(Number(v.output_tokens)<1||Number(v.output_tokens)>=Number(v.context_tokens)))throw new CommandFieldError('output_tokens', '输出长度须大于零且小于上下文长度。', ['context_tokens'])
      if(id==='capabilities')for(const k of ['tenant_id','app_id','configuration_id'])body[k]=v[k]||null
      if(editing)body.revision=r.revision
      return body
    }}
}

export function ModuleActions({id,row:r,data,onSaved}:{id:string;row?:RecordValue;data:RecordValue|null;onSaved:()=>void}){
  const {platform,control,bootstrap,preview}=useSession()
  const [command,setCommand]=useState<Command|null>(null),[reading,setReading]=useState(false)
  const [config,setConfig]=useState<RecordValue|null>(null)
  const saved=useRef(false),mounted=useRef(true)
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
  const readonlySource=(data?.source_scope as RecordValue|undefined)?.readonly===true
  const purchase=['procurement','supplier-costs'].includes(id)
  const tech=purchase||['models','capabilities','providers'].includes(id)
  const commands:(Command & {disabled?: boolean})[]=[]
  const sync=(title:string,body:RecordValue):Command=>({title,path:'/sync',poll:'/sync',payload:()=>body})
  const code=String(r?.ai_app_code??''),accessible=strings(r?.accessible_sns),sns=[...new Set([...accessible,...strings(r?.configured_sns)])],sn=sns[0]??String(r?.sn??'')
  const child=code.startsWith('app_u_'),root=bootstrap?.principal.role==='superadmin'||preview
  const op=(action:string,title:string,target:string):Command=>({title,path:'/operations',confirm:target,hint:action==='activate'?'正式激活仅可执行一次，有效期从激活时开始。':action==='delete'?'永久删除此上游子应用。':'清除该子应用的上游对话记忆。',payload:(_,operation_id)=>({operation_id,action,sn,app_code:code,confirm:target})})
  if(purchase)commands.push(...procurementActions(id,r,data?.day ? String(data.day) : undefined))
  else if(tech){
    if(id==='providers'&&!r)commands.push(...directProviders.map(p=>technical(id,undefined,p)))
    commands.push(technical(id,r))
    if(id==='models' && root && r?.enabled === true && r.id !== 'qwen3.7-plus') {
      const model=String(r.id)
      commands.push({title:'下线模型',confirm:model,hint:'修改 Platform 草稿启用状态；节点是否停止新调用须查看发布与节点回执。',
        path:'/models/'+encodeURIComponent(model),patch:true,payload:()=>({enabled:false,revision:r.revision})})
    }
  }
  if(!r&&['upstream','sync','licenses','applications','voices','devices','dealers'].includes(id))commands.push(sync('从上游拉取',{action:'pull'}))
  if(root&&r&&id==='licenses')commands.push({...op('activate','正式激活',sn),
    disabled:!sn||!r.binding_matches||!!r.formal_activated_count||!['bound','informal_activated','activate_ended'].includes(String(r.status))})
  if(r&&id==='applications')commands.push({...sync('同步上游配置',{action:'provision',app_id:r.id}),disabled:!!r.disabled})
  if(r&&id==='upstream'){
    commands.push({...sync('拉取应用快照',{action:'pull',sn,app_code:code}),disabled:!sn})
    if(child)commands.push(
      {...sync('同步已保存草稿',{action:'push',sn,app_code:code,revision:r.draft_revision}),disabled:!sn||!['pending','failed'].includes(String(r.sync_state))},
      {...op('clear_memory','清除记忆',code),disabled:!sn||accessible.length!==1},
      {...op('delete','删除子应用',code),disabled:!sn||accessible.length!==1},
    )
  }
  if(!r&&id==='voices'&&data&&data.cloning_enabled!==false){
    const available=strings(data.registration_models).length?strings(data.registration_models):models
    const preferred=String(data.recommended_model||available[0])
    commands.push({title:'注册音色',hint:'选择与父应用一致的合成模型。音频需至少 16 kHz，建议提供 10～20 秒连续语音。',path:'/voices',poll:'/voices',upload:true,fields:[
      {key:'name',label:'音色名称',required:true},{key:'model',label:'合成模型',kind:'select',initial:available.includes(preferred)?preferred:available[0],options:available},
      ...(data.upload_enabled?[{key:'file',label:'本地音频（最多 5 MiB）',kind:'file'} as Field]:[]),{key:'audio_file_url',label:'公网音频 URL',kind:'url'}],payload:({name,model,audio_file_url},operation_id)=>({name,model,audio_file_url,operation_id})})
  }
  if(r&&id==='voices'){
    if((data?.preview as RecordValue)?.allowed)commands.push({title:'生成试听',path:'/voices/preview',poll:'/voices/preview',audio:true,payload:(_,operation_id)=>({operation_id,voice_code:r.code})})
    if(r.can_delete)commands.push({title:'删除音色',path:'/voices/delete',poll:'/voices/delete',confirm:String(r.code),payload:(_,operation_id)=>({operation_id,voice_code:r.code,confirm:r.code})})
  }
  if(root&&id==='audit'&&r?.action==='create')commands.push({title:'核实创建结果',disabled:r.status!=='uncertain',path:'/operations/reconcile',confirm:String(r.id),fields:[{key:'fields',kind:'json',label:'原创建请求的配置字段'}],payload:v=>({operation_id:r.id,confirm:r.id,fields:v.fields})})
  if(root&&id==='bindings'&&r)commands.push({title:'核实绑定',disabled:r.status!=='pending_reconcile',path:'/voices/bindings/reconcile',fields:[{key:'children',label:'已确认的操作编号与子应用 Code 映射',kind:'json'}],payload:v=>({job_id:r.id,children:v.children})})
  async function openConfig(create:boolean){
    if(!platform||reading)return
    setReading(true)
    try{
      const reply=await platform.request('/app?'+new URLSearchParams({sn,code}))
      if(!mounted.current)return
      const app=(reply.data??{}) as RecordValue
      if((!child||readonlySource)&&!create){setConfig(app);return}
      const fields:Field[]=[
        ...(create?[{key:'sn',label:'所属设备 SN',kind:'select',options:sns,initial:sn} as Field]:[{key:'name',label:'应用名称',initial:app.name}]),
        {key:'timbre_code',label:'音色 Code',initial:app.timbre_code},{key:'prologue',label:'开场白',kind:'textarea',initial:app.prologue},{key:'enable_search',label:'启用联网搜索',kind:'boolean',initial:!!app.enable_search},{key:'llm_variable',label:'自定义变量',kind:'json',initial:app.llm_variable}]
      const revision=(reply.draft as RecordValue)?.revision??0
      setCommand({title:create?'创建子应用':'编辑本地草稿',hint:create?code:'草稿版本 '+revision+' · 保存后可单独同步至上游',fields,path:create?'/operations':'/drafts',payload:(v,operation_id)=>{
        const {sn:selected,...config}=v
        if(!config.timbre_code)delete config.timbre_code
        return create?{operation_id,action:'create',sn:selected,app_code:code,fields:config}:{sn,app_code:code,fields:config,revision}
      }})
    }catch(e){if(mounted.current)toast.error('读取操作配置失败', {description:(e as Error).message})}finally{if(mounted.current)setReading(false)}
  }
  async function openCommand(c:Command) {
    const binding=id==='procurement'&&c.fields?.some(f=>f.key==='provider_id')
    if(!c.fields?.some(f=>f.key==='provider_id')||!control){setCommand(c);return}
    setReading(true)
    try {
      const catalog=await control.request('/providers')
      if(!mounted.current)return
      const providers=Array.isArray(catalog.items)?catalog.items as RecordValue[]:[]
      const bound=new Set(binding&&Array.isArray(data?.items)?data.items.flatMap(a=>strings(a.connections)):[])
      const options=providers.filter(p=>!bound.has(String(p.id)))
      const ids=options.map(p=>String(p.id))
      const labels=Object.fromEntries(options.map(p=>[String(p.id),String(p.name)+' · '+String(p.base_url)+' · '+String(p.id)]))
      if(r?.provider_id&&!ids.includes(String(r.provider_id)))ids.unshift(String(r.provider_id))
      if(!ids.length)throw Error(binding?'没有可绑定的供应商连接。请在模型供应商中创建连接，或核对已有归属。':'请先创建供应商，再配置模型。')
      setCommand({...c,fields:c.fields?.map(f=>f.key==='provider_id'?{...f,kind:'select',options:binding?['',...ids]:ids,optionLabels:binding?{'':'请选择连接',...labels}:labels,initial:binding?'':r?.provider_id??ids[0]}:f)})
    }catch(e){if(mounted.current)toast.error('读取操作配置失败', {description:(e as Error).message})}finally{if(mounted.current)setReading(false)}
  }
  return <>{(readonlySource?[]:commands).map((c,index)=><Button key={c.title} size={r?'sm':'default'}
    variant={r?'ghost':index===commands.length-1 && (tech || c.path==='/voices')?'default':'outline'} disabled={c.disabled||reading||preview||(!data&&c.path!=='/sync')} onClick={()=>void openCommand(c)}>{c.title}</Button>)}
    {r&&id==='upstream'&&<RelatedDevices app={r}/>}
    {r&&id==='upstream'&&<><Button variant="ghost" size="sm" disabled={reading||!sn} onClick={()=>void openConfig(false)}>{child&&!readonlySource?'编辑草稿':'查看配置'}</Button>{!readonlySource&&code===bootstrap?.settings?.app_code&&<Button variant="ghost" size="sm" disabled={reading||!sn} onClick={()=>void openConfig(true)}>创建子应用</Button>}</>}
    {config&&<GuardedDialog title="应用配置" onClose={()=>setConfig(null)}><dl className="dialog-fields">{['name','timbre_code','prologue','enable_search','llm_variable'].map((k,i)=><div key={k}><dt className="text-sm text-muted-foreground">{['应用名称','音色','开场白','联网搜索','自定义变量'][i]}</dt><dd className="break-all">{display(config[k])}</dd></div>)}</dl></GuardedDialog>}
    {command&&(tech?control:platform)&&<CommandDialog command={command} client={(tech?control:platform)!} onClose={()=>{setCommand(null);if(saved.current){saved.current=false;onSaved()}}} onSaved={()=>{saved.current=true}}/>}
  </>
}
