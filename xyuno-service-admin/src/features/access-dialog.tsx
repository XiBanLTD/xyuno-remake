import { Checkbox } from '@/components/ui/checkbox'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {accessPath,type AccessCollection} from '@/api/access'
import {ApiError, type RecordValue} from '@/api/client'
import {useSession} from '@/api/session'
import {GuardedDialog} from '@/components/shared/dialog'
import {AccessPicker,type PickerStatus} from './access-picker'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {Textarea} from '@/components/ui/textarea'

const object = (v:unknown):RecordValue => v && typeof v==='object' && !Array.isArray(v) ? v as RecordValue : {}
const text = (v:unknown) => v===undefined || v===null ? '' : String(v)
const rows = (v:unknown):RecordValue[] => Array.isArray(v) ? v.map(object) : []
const canonical = (v:unknown):string => Array.isArray(v) ? '['+v.map(canonical).join(',')+']' : v && typeof v==='object' ? '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(object(v)[k])).join(',')+'}' : JSON.stringify(v)??''
const titles:Record<string,string>={create_dealer:'创建代理商',set_plan:'设置账号权益',rotate_login:'轮换管理口令',disable_dealer:'调整账号状态',create_application:'创建平台 APP',configure_application:'配置平台 APP',delete_application:'删除平台 APP',create_device:'创建 SK',configure_device:'配置 SK',reveal_device_key:'查看 SK',delete_device_key:'删除 SK'}
const configDefaults:RecordValue={instructions:'',timbre_code:'',profile_enabled:true,voice_codes:[],prologue:'',enable_search:false,llm_variable:{}}
type Fields={name:string;dealer_id:string;app_id:string;instructions:string;timbre_code:string;voice_codes:string;prologue:string;llm_variable:string;profile_enabled:boolean;enable_search:boolean;disabled:boolean;expires_at:string;max_apps:string;concurrency:string;concurrency_max:string;concurrency_editable:boolean}
function localDate(value:unknown){const seconds=Number(value);if(!seconds)return '';const d=new Date(seconds*1000);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16)}
function timestamp(value:string){if(!value)return 0;const time=Date.parse(value);if(!Number.isFinite(time))throw new Error('请输入有效的到期时间。');return Math.floor(time/1000)}
function integer(value:string,label:string){if(!/^\d+$/.test(value)||Number(value)>1000000)throw new Error(label+'必须是 0～1000000 的整数。');return Number(value)}
function initial(action:string,row:RecordValue,principal:string):Fields{
 const plan=object(row.plan),config=action==='configure_device'?object(row.overrides):object(row.config)
 return {name:text(row.name),dealer_id:text(row.dealer_id)||principal,app_id:text(row.app_id),instructions:text(config.instructions),timbre_code:text(config.timbre_code),voice_codes:Array.isArray(config.voice_codes)?config.voice_codes.join('\n'):'',prologue:text(config.prologue),llm_variable:JSON.stringify(config.llm_variable??{},null,2),profile_enabled:config.profile_enabled!==false,enable_search:!!config.enable_search,disabled:!!row.disabled,expires_at:localDate(action==='set_plan'?plan.expires_at:row.expires_at),max_apps:text(plan.max_apps??1),concurrency:text(plan.concurrency??0),concurrency_max:text(plan.concurrency_max??plan.concurrency??0),concurrency_editable:!!plan.concurrency_editable}
}
export function accessPayload(action:string,row:RecordValue,f:Fields,root:boolean,promptVariable=''):RecordValue{
 if(action==='create_dealer')return {action,name:f.name}
 if(action==='rotate_login')return {action,dealer_id:row.id}
 if(action==='disable_dealer')return {action,dealer_id:row.id,disabled:!row.disabled}
 if(action==='set_plan')return {action,dealer_id:row.id,concurrency:integer(f.concurrency,'总并发'),...(root?{expires_at:timestamp(f.expires_at),max_apps:integer(f.max_apps,'应用名额'),concurrency_max:integer(f.concurrency_max,'并发上限'),concurrency_editable:f.concurrency_editable}:{})}
 if(action==='delete_application')return {action,app_id:row.id}
 if(action==='delete_device_key'||action==='reveal_device_key')return {action,device_id:row.id}
 if(action==='create_device')return {action,app_id:f.app_id,name:f.name}
 if(action==='configure_device')return {action,device_id:row.id,assignment_version:row.assignment_version,app_id:f.app_id,name:f.name,disabled:f.disabled,overrides:{timbre_code:f.timbre_code},expires_at:timestamp(f.expires_at)}
 if(action==='create_application'||action==='configure_application'){
  let variables:unknown;try{variables=JSON.parse(f.llm_variable)}catch{throw new Error('自定义变量必须是有效的 JSON 对象。')}
  if(!variables||typeof variables!=='object'||Array.isArray(variables))throw new Error('自定义变量必须是 JSON 对象。')
  if(promptVariable&&Object.hasOwn(variables,promptVariable))throw new Error('请在提示词字段填写 '+promptVariable+'，不要在变量中重复填写。')
  const config:RecordValue={instructions:f.instructions,timbre_code:f.timbre_code,voice_codes:f.voice_codes.split(/[\n,]/).map(s=>s.trim()).filter(Boolean),prologue:f.prologue,llm_variable:variables,profile_enabled:f.profile_enabled,enable_search:f.enable_search}
  if(action==='configure_application')for(const [key,value] of Object.entries(configDefaults))if(!Object.hasOwn(object(row.config),key)&&canonical(config[key])===canonical(value))delete config[key]
  return {action,name:f.name,config,...(action==='configure_application'?{app_id:row.id,version:row.version,disabled:f.disabled}:root?{dealer_id:f.dealer_id}:{})}
 }
 throw new Error('此操作尚未接入。')
}
/** Which single record a read can use to prove the final state of an unknown write. Creates and credential rotations have none: a same-name record is not proof. */
export function verificationTarget(body:RecordValue):{collection:AccessCollection;id:string}|null{
 const target=(collection:AccessCollection,value:unknown)=>typeof value==='string'&&value?{collection,id:value}:null
 if(body.action==='disable_dealer'||body.action==='set_plan')return target('accounts',body.dealer_id)
 if(body.action==='configure_application'||body.action==='delete_application')return target('applications',body.app_id)
 if(body.action==='configure_device'||body.action==='delete_device_key')return target('devices',body.device_id)
 return null
}
/** Read verification can establish current state, never reconstruct an unknown newly issued secret. `data` is the by-id `/access` reply of `verificationTarget`. */
export function confirmedByRead(body:RecordValue,data:RecordValue):boolean{
 const apps=rows(data.applications),devices=rows(data.devices),accounts=rows(data.accounts)
 const account=accounts.find(r=>r.id===body.dealer_id),app=apps.find(r=>r.id===body.app_id),device=devices.find(r=>r.id===body.device_id)
 if(body.action==='disable_dealer')return !!account&&!!account.disabled===body.disabled
 if(body.action==='set_plan')return !!account&&Object.entries(body).filter(([k])=>!['action','dealer_id'].includes(k)).every(([k,v])=>k==='concurrency_editable'?!!object(account.plan)[k]===v:object(account.plan)[k]===v)
 if(body.action==='delete_application')return Array.isArray(data.applications)&&!app
 if(body.action==='delete_device_key')return Array.isArray(data.devices)&&!device
 if(body.action==='configure_application')return !!app&&Number(app.version)>=Number(body.version)&&app.name===body.name&&!!app.disabled===body.disabled&&canonical(app.config)===canonical(body.config)
 if(body.action==='configure_device')return !!device&&Number(device.assignment_version)>Number(body.assignment_version)&&['app_id','name','expires_at'].every(k=>device[k]===body[k])&&!!device.disabled===body.disabled&&canonical(device.overrides)===canonical(body.overrides)
 return false
}
export function AccessDialog({action,row={},onClose,onSaved}:{action:string;row?:RecordValue;onClose:()=>void;onSaved:()=>void}){
 const {platform,bootstrap}=useSession(),root=bootstrap?.principal.role==='superadmin'
 const [start]=useState(()=>initial(action,row,bootstrap?.principal.id??'')),[fields,setFields]=useState(start)
 const [busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<RecordValue|null>(null),[catalog,setCatalog]=useState<{status:PickerStatus;message:string}>({status:'loading',message:''}),[showSecret,setShowSecret]=useState(false),[copyMessage,setCopyMessage]=useState(''),[verified,setVerified]=useState(false)
 const [voiceCatalog,setVoiceCatalog]=useState<RecordValue[]>([])
 useEffect(()=>{if(!platform||!['create_application','configure_application','configure_device'].includes(action))return;const abort=new AbortController();platform.request('/voices',undefined,abort.signal).then(r=>{if(!abort.signal.aborted)setVoiceCatalog(rows(r.voices))}).catch(()=>{});return()=>abort.abort()},[action,platform])
 const pending=useRef<RecordValue|null>(null),inFlight=useRef(false),live=useRef(true)
 const appForm=action==='create_application'||action==='configure_application',deviceForm=action==='create_device'||action==='configure_device',planForm=action==='set_plan'
 useEffect(()=>{live.current=true;return()=>{live.current=false}},[])
 const set=<K extends keyof Fields>(key:K,value:Fields[K])=>setFields(f=>({...f,[key]:value}))
 const promptVariable=text((bootstrap as unknown as RecordValue|null)?.prompt_variable)
 let dirty=false;try{dirty=canonical(accessPayload(action,row,fields,root,promptVariable))!==canonical(accessPayload(action,row,start,root,promptVariable))}catch{dirty=canonical(fields)!==canonical(start)}
 const label=(name:string,children:ReactNode,hint?:string)=><label className="admin-form-field font-medium"><span>{name}</span><span className="admin-form-control grid gap-1.5">{children}{hint&&<span className="text-xs leading-relaxed text-muted-foreground font-normal">{hint}</span>}</span></label>
 const group=(name:string,children:ReactNode)=><div role="group" aria-label={name} className="admin-form-field font-medium"><span aria-hidden="true">{name}</span><span className="admin-form-control grid gap-1.5">{children}</span></div>
 const input=(key:keyof Fields,options:Record<string,unknown>={})=><Input value={text(fields[key])} onChange={e=>set(key,e.target.value as never)} disabled={busy||unknown||!!result} {...options}/>
 const check=(key:'disabled'|'profile_enabled'|'enable_search'|'concurrency_editable',name:string,disabled=false)=><label className="admin-form-field"><span>{name}</span><span className="admin-form-control flex min-h-9 items-center"><Checkbox checked={fields[key]} onCheckedChange={e=>set(key,(e === true))} disabled={busy||unknown||!!result||disabled}/></span></label>
 const isRootRow=row.role==='superadmin'||row.id==='root'
 const needsCatalog=deviceForm||(action==='create_application'&&root)
 const appFilter=row.dealer_id?{dealer_id:text(row.dealer_id),disabled:'0'}:{disabled:'0'}
 const onCatalog=(status:PickerStatus,message='')=>setCatalog({status,message})
 const blocked=!platform||!!result||unknown||busy||(action==='delete_application'&&Number(row.device_count)>0)||(planForm&&!root&&!object(row.plan).concurrency_editable)||(needsCatalog&&catalog.status!=='ready')
 async function submit(){
  if(blocked||inFlight.current)return
  let body:RecordValue;try{body=accessPayload(action,row,fields,root,promptVariable)}catch(e){setError(e instanceof Error?e.message:'请检查输入。');return}
  pending.current=body;inFlight.current=true;setBusy(true);setError('')
  try{const reply=await platform!.request('/access',body);if(!live.current)return;setResult(reply);onSaved()}
  catch(e){if(!live.current)return;setError(e instanceof Error?e.message:'请求失败。');if(e instanceof ApiError&&e.uncertain)setUnknown(true)}
  finally{inFlight.current=false;if(live.current)setBusy(false)}
 }
 async function verify(){
  if(!platform||!pending.current||busy)return;setBusy(true);setError('')
  try{
   const target=verificationTarget(pending.current)
   if(!target){setError('此操作无法用只读查询证明最终结果。仍禁止重复提交，请联系管理员核实原记录；新建或轮换口令不能仅凭同名记录确认。');return}
   // Only the written record is read, by id; the reply must carry the collection list for a missing record to count as deleted.
   const data=await platform.request(accessPath(target.collection,{ids:[target.id],limit:1}));if(!live.current)return
   if(confirmedByRead(pending.current,data)){setUnknown(false);setVerified(true);setResult({});onSaved()}else setError('已读取最新记录，但无法证明这次请求的最终结果。仍禁止重复提交，请联系管理员核实原记录；新建或轮换口令不能仅凭同名记录确认。')}
  catch(e){if(live.current)setError(e instanceof Error?e.message:'读取核实失败。')}
  finally{if(live.current)setBusy(false)}
 }
 const secret=text(result?.issued_login||result?.issued_sk)
 const title=titles[action]??'平台操作'
 return <GuardedDialog title={title} description={result?'以下为当前管理服务返回的结果。':'保留原有账号归属、配置版本与业务流程。'} onClose={onClose} dirty={!result&&dirty} busy={busy||unknown} wide={appForm} footer={result?<Button onClick={onClose}>完成</Button>:unknown?<Button variant="outline" disabled={busy} onClick={()=>void verify()}>{busy?'核实中…':'读取最新记录核实'}</Button>:<Button disabled={blocked} onClick={()=>void submit()}>{busy?'提交中…':action==='reveal_device_key'?'读取 SK':action.startsWith('delete_')?'确认删除':action==='rotate_login'?'确认轮换':'确认提交'}</Button>}>
  <datalist id="service-voice-options">{voiceCatalog.filter(v=>v.shared||!root||v.creator_id===fields.dealer_id).map(v=><option key={text(v.code)} value={text(v.code)}>{text(v.name)}</option>)}</datalist>
  {result?<div className="space-y-4">
   <div role="status" className="rounded-lg border bg-muted/40 p-4 text-sm leading-relaxed">{verified?'最新记录已符合所提交的配置或删除状态；这不代表可以推断底层同步已完成。':result.sync_error?'平台 APP 已保存，但同步尚未启动。请在原 APP 上处理同步，不要重复新建。':result.sync_skipped==='unchanged'?'配置没有变化，无需同步。':result.sync_skipped==='disabled'?'APP 已保存并停用。':result.sync?'平台 APP 已保存，同步任务已受理。请在“同步任务”页面查询原任务，受理不代表完成。':action==='reveal_device_key'?'已读取原 SK，没有生成新密钥。':'管理服务已确认操作成功。'}</div>
   {!!result.sync_error&&<p role="alert" className="text-sm text-warning">{text(result.sync_error)}</p>}
   {!!result.sync&&<div className="rounded-lg border p-3 text-sm">同步任务：<code>{text(object(object(result.sync).job).id)||'请前往同步任务查看'}</code><p className="mt-1 text-muted-foreground">{text(object(object(result.sync).job).message)}</p></div>}
   {secret&&<div className="space-y-3 rounded-lg border p-4">{label(result.issued_login?'管理口令 · 仅展示一次':'设备 SK',<Input aria-label="签发的凭据" type={showSecret?'text':'password'} readOnly value={secret} autoComplete="off"/>,result.issued_login?'服务端只保存校验摘要，请妥善保存。关闭后本页面不再保留。':'SK 不可修改或重发。请仅交给所属设备使用。')}<div className="flex gap-2"><Button variant="outline" size="sm" onClick={()=>setShowSecret(v=>!v)}>{showSecret?'隐藏':'显示'}</Button><Button variant="outline" size="sm" onClick={()=>void navigator.clipboard.writeText(secret).then(()=>setCopyMessage('已复制，请妥善保存。')).catch(()=>setCopyMessage('复制失败，请选择内容手动复制。'))}>复制</Button></div><p className="text-xs text-muted-foreground" role="status">{copyMessage}</p></div>}
  </div>:<div className="space-y-4">
   {unknown&&<div className="rounded-lg border border-warning/40 bg-warning/5 p-4 text-sm" role="alert">请求结果未知。为避免重复创建、重复轮换或丢失结果，当前禁止再次提交和关闭。可只读查询核实；无法核实时需管理员检查原请求记录。</div>}
   {error&&<p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
   {needsCatalog&&catalog.status==='error'&&<p role="alert" className="rounded-md border p-3 text-sm text-muted-foreground">可选账号 / APP 未能加载：{catalog.message}。依赖所属资源的创建操作暂不可提交。</p>}
   {action==='create_dealer'&&label('代理商名称',input('name',{maxLength:80,autoComplete:'off'}),'名称为 1～80 个字符；提交成功后仅展示一次管理口令。')}
   {planForm&&<><p className="text-sm text-muted-foreground">{text(row.name)} · {text(row.id)}</p>{root&&<>{label('到期时间',input('expires_at',{type:'datetime-local'}),'留空表示无限期。')}{label('应用名额',input('max_apps',{type:'number',min:0,max:1000000}))}{label('允许的最大总并发',input('concurrency_max',{type:'number',min:0,max:1000000,disabled:busy||unknown||isRootRow}))}{check('concurrency_editable','允许代理商自行调整总并发',isRootRow)}</>}{label('账号总并发',input('concurrency',{type:'number',min:root?0:1,max:1000000,disabled:busy||unknown||isRootRow||(!root&&!object(row.plan).concurrency_editable)}),'APP、SK 与试听共享。0 表示账号级不限；每个 SK 固定并发 1，SK 数量和请求额度不限。保存仅影响新请求。')}</>}
   {appForm&&<>{action==='create_application'&&root&&group('所属代理商',<AccessPicker client={platform} collection="accounts" noun="所属账号" value={fields.dealer_id} onChange={e=>set('dealer_id',e)} emptyLabel="请选择所属账号" disabled={busy||unknown} onStatus={onCatalog}/>)}{label('APP 名称',input('name',{maxLength:80}))}{label('提示词',<Textarea maxLength={8000} rows={4} value={fields.instructions} disabled={busy||unknown} onChange={e=>set('instructions',e.target.value)}/>,promptVariable?'提示词变量：'+promptVariable:'服务端尚未配置提示词变量；同步能力以服务端为准。')}{label('默认音色 Code',input('timbre_code',{maxLength:256,list:'service-voice-options'}))}{label('可选音色 Code',<Textarea rows={2} value={fields.voice_codes} disabled={busy||unknown} onChange={e=>set('voice_codes',e.target.value)}/>,'每行一个，可使用公共音色及所属账号已注册成功的音色。')}{label('开场白',<Textarea rows={2} maxLength={4000} value={fields.prologue} disabled={busy||unknown} onChange={e=>set('prologue',e.target.value)}/>)}{label('其他自定义变量（JSON 对象）',<Textarea rows={3} value={fields.llm_variable} disabled={busy||unknown} onChange={e=>set('llm_variable',e.target.value)} className="font-mono text-xs"/>)}{check('profile_enabled','启用设备画像')}{check('enable_search','启用联网搜索')}{action==='configure_application'&&check('disabled','停用应用')}<p className="text-xs leading-relaxed text-muted-foreground">创建或配置保存后由原控制 API 受理同步。同步失败仍保留本地配置；停用只保存。此页面不会直接调用底层执行。</p></>}
   {deviceForm&&<>{label('SK 名称 / 设备备注',input('name',{maxLength:80}))}{group('绑定 APP',<AccessPicker client={platform} collection="applications" noun="APP" value={fields.app_id} onChange={e=>set('app_id',e)} filter={appFilter} emptyLabel="请选择 APP" disabled={busy||unknown} onStatus={onCatalog}/>)}{action==='configure_device'&&<>{label('设备专属音色 Code',input('timbre_code',{maxLength:256,list:'service-voice-options'}),'留空继承 APP；必须是绑定 APP 的可选音色。')}{label('设备有效期',input('expires_at',{type:'datetime-local'}),'留空继承代理商；不可超过代理商到期时间。')}{check('disabled','停用设备')}</>}<p className="text-xs text-muted-foreground">SK 创建后不变；换绑后须新建会话，历史记录保留。每个 SK 并发固定为 1。</p></>}
   {action==='rotate_login'&&<p className="text-sm leading-relaxed">确认轮换「{text(row.name)}」的管理口令？旧管理口令将立即失效，设备 SK 保持有效。新口令仅展示一次。</p>}
   {action==='disable_dealer'&&<p className="text-sm leading-relaxed">确认{row.disabled?'启用':'停用'}「{text(row.name)}」？{!row.disabled&&'该代理商下所有设备将暂时不可用。'}</p>}
   {action==='delete_application'&&<p className="text-sm leading-relaxed">删除「{text(row.name)}」后应用将停用并保留审计记录，不能恢复。{Number(row.device_count)>0?'此 APP 仍有 SK，必须先换绑或删除这些 SK。':''}</p>}
   {action==='delete_device_key'&&<p className="text-sm leading-relaxed">删除「{text(row.name)}」后，该 SK 立即失效且不能恢复；历史与审计记录保留。</p>}
   {action==='reveal_device_key'&&<p className="text-sm leading-relaxed">读取「{text(row.name)}」现有的 SK。不会修改或重发密钥；如旧 SK 缺少备份，以服务端错误提示为准。</p>}
  </div>}
 </GuardedDialog>
}
