import { demoSort } from "./report-sort";
import {object, rows, str, type Row} from '../../../live/infra/api'
import {DemoFailure, page, type DemoContext} from './state'

const dayMs=86400_000
const dateInChina=(time:number)=>new Date(time+8*3600_000).toISOString().slice(0,10)
const numberSum=(list:Row[],key:string)=>list.reduce((n,row)=>n+Number(row[key]??0),0)
const inScope=(row:Row,query:URLSearchParams,keys:string[])=>keys.every(k=>!query.get(k)||(['channel','status'].includes(k) ? query.get(k)!.split(',').includes(str(row[k])) : str(row[k])===query.get(k)))
function groupBy(list:Row[],key:(r:Row)=>string) {
  const groups=new Map<string,Row[]>()
  for(const row of list){const k=key(row);groups.set(k,[...(groups.get(k)??[]),row])}
  return groups
}
function usageSummary(list:Row[]):Row {
  const complete=list.filter(r=>r.input_tokens!=null&&r.output_tokens!=null), partial=list.filter(r=>(r.input_tokens==null)!==(r.output_tokens==null))
  const users=new Set(list.map(r=>r.user_id)), knownUsers=new Set(complete.map(r=>r.user_id))
  const input=numberSum(complete,'input_tokens'), output=numberSum(complete,'output_tokens'), total=input+output
  const times=list.map(r=>str(r.created_at)).sort()
  return {request_count:list.length,user_count:users.size,known_user_count:knownUsers.size,
    input_tokens:complete.length?input:null,output_tokens:complete.length?output:null,total_tokens:complete.length?total:null,
    complete_count:complete.length,partial_count:partial.length,missing_count:list.length-complete.length-partial.length,
    coverage_pct:list.length?Math.round(100*complete.length/list.length):null,
    tokens_per_user:complete.length?Math.round(total/users.size):null,tokens_per_known_user:complete.length?Math.round(total/knownUsers.size):null,
    tokens_per_request:complete.length?Math.round(total/complete.length):null,charged_microcredits:numberSum(list,'charged'),
    reserved_count:list.filter(r=>r.status==='reserved').length,pending_usage_count:list.filter(r=>r.status==='pending_usage').length,pending_reconcile_count:list.filter(r=>r.status==='pending_reconcile').length,conflict_count:0,
    first_request_at:times[0],last_request_at:times.at(-1),updated_at:times.at(-1)}
}
export function contentTotals(publications:Row[],reviews:Row[]) {
  const categories=[['shared_works',publications],['product_reviews',reviews]] as const
  const items=categories.map(([category,list])=>({category,item_count:list.length,structured_bytes:numberSum(list,'size_bytes'),asset_bytes:0}))
  return {complete:true,conversation_count:0,message_count:0,personal_work_count:0,shared_work_count:publications.length,work_count:publications.length,
    total_bytes:numberSum(items,'structured_bytes'),asset_bytes:0,pending_asset_count:0,deleting_asset_count:0,categories:items,
    dimensions:Array.from(groupBy(publications,r=>str(r.kind)),([dimension,list])=>({category:'shared_works',dimension,item_count:list.length,structured_bytes:numberSum(list,'size_bytes')}))}
}
function statistics(ctx:DemoContext,accountId?:string):Row {
  const {db:{tables:t},query}=ctx,now=Date.now()
  const from=query.get('date_from')||dateInChina(now-6*dayMs),to=query.get('date_to')||dateInChina(now)
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to||Date.parse(to)-Date.parse(from)>366*dayMs)throw new DemoFailure('请选择有效统计时间范围。')
  const scope=(r:Row)=>inScope(r,query,['tenant_id'])&&(!accountId||r.account_id===accountId)
  const requests=t['model-usage'].filter(r=>{
    const day=dateInChina(Date.parse(str(r.created_at)))
    return scope(r)&&inScope(r,query,['user_id','model','channel','status','request_id'])&&day>=from&&day<=to
  })
  const pubs=t.publications.filter(scope),reviews=t.reviews.filter(scope)
  const groups=(key:string)=>Array.from(groupBy(requests,r=>str(r[key])),([key,list])=>({key,...usageSummary(list)}))
  const data:Row={as_of:new Date(now).toISOString(),window:{date_from:from,date_to:to},ready:true,
    model:usageSummary(requests),content:contentTotals(pubs,reviews),by_model:groups('model'),by_channel:groups('channel'),by_purpose:groups('purpose'),
    trend:Array.from(groupBy(requests,r=>dateInChina(Date.parse(str(r.created_at)))),([day,list])=>({day,...usageSummary(list)}))}
  if(ctx.segments[1]!=='users')return data
  const accountIds=new Set([...requests,...pubs,...reviews].map(r=>str(r.account_id)))
  let items:Row[]=Array.from(accountIds,id=>{
    const list=requests.filter(r=>r.account_id===id),user=t.accounts?.find(r=>r.id===id),example=(list[0]||pubs.find(r=>r.account_id===id)||reviews.find(r=>r.account_id===id))!
    return {...contentTotals(pubs.filter(r=>r.account_id===id),reviews.filter(r=>r.account_id===id)),...usageSummary(list),account_id:id,
      user_id:example.user_id||user?.upstream_user_id||id,tenant_id:example.tenant_id,name:user?.name||example.account_name||id,product_status:user?.product_status}
  })
  if(query.get('user_id')||query.get('model')||query.get('channel'))items=items.filter(r=>Number(r.request_count)>0)
  const [field, direction='desc']=(query.get('sort')||'total_tokens').split(':');
  items=demoSort(items,field+':'+direction)
  return {...data,...page(items,query)}
}
function systemOverview(ctx:DemoContext):Row {
  const t=ctx.db.tables
  const pending=(name:string,k:string,value:string)=>(t[name]||[]).filter(r=>r[k]===value).length
  return {pending:{tickets:pending('tickets','status','open'),participations:pending('participations','review_status','pending'),
    withdrawals:pending('withdrawals','status','pending'),earnings:t.earnings.filter(r=>r.status==='pending'&&Date.parse(str(r.available_at))<=Date.now()).length},
    capabilities:{manual_moderation:true,social:true,account_safety:true,payments:{mode:'sandbox',available:true},
      identity_verification:{available:false},email_delivery:false,push_notifications:false,durable_events:true,history_retention_days:30}}
}
function dashboard(ctx:DemoContext):Row|undefined {
  const {db:{tables:t},segments:[,action],method,query,body}=ctx
  const [settings]=t.dashboardSettings??=[{interval_minutes:5,revision:1,can_edit:true}]
  if(action==='settings'){
    if(method==='GET')return settings
    if(method!=='PATCH')return
    if(settings.revision!==body.revision)throw new DemoFailure('设置已变化，请重新读取。',409,'revision_conflict')
    if(![1,5,10,15,30,60,120,360,1440].includes(Number(body.interval_minutes)))throw new DemoFailure('请选择有效的更新间隔。')
    settings.interval_minutes=body.interval_minutes;settings.revision=Number(settings.revision)+1
    return settings
  }
  const audits=t.dashboardAudits??=[]
  if(action==='push-weights'&&method==='POST'){
    const ids=Array.isArray(body.publication_ids)?body.publication_ids.map(str):[]
    if(!ids.length||!str(body.reason).trim()||!['boost','revoke'].includes(str(body.action)))throw new DemoFailure('请选择作品并填写原因。')
    const result=ids.map(id=>{
      const pub=t.publications.find(row=>row.id===id&&row.status==='published')
      if(!pub)throw new DemoFailure('作品已下架或不存在。',409,'invalid_state')
      const value=body.action==='revoke'?10000:Number(body.multiplier_bps)
      if(![10000,15000,20000,25000,30000].includes(value))throw new DemoFailure('倍率无效。')
      const multiplier=value/10000
      const days=({ '7d':7,'30d':30,permanent:0 })[str(body.expires_in)]
      if(days===undefined)throw new DemoFailure('请选择有效期。')
      pub.multiplier=multiplier;pub.weight_expires_at=days&&value!==10000?new Date(Date.now()+days*dayMs).toISOString():null
      const record={id:crypto.randomUUID(),publication_id:id,name:pub.name,multiplier,multiplier_bps:value,action:body.action,reason:body.reason,created_at:new Date().toISOString(),actor_id:'root'}
      audits.unshift(record);return record
    });return {items:result}
  }
  if(action||method!=='GET')return
  const view=query.get('view')||'overview',range=query.get('range')||'30d'
  const end=range==='custom'?Date.parse(query.get('to')||''):Date.now()
  const start=range==='custom'?Date.parse(query.get('from')||''):end-({ '24h':1,'3d':3,'7d':7,'15d':15,'30d':30,'90d':90 }[range]??30)*dayMs
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)throw new DemoFailure('时间范围无效。')
  const scope=(row:Row)=>inScope(row,query,['tenant_id'])
  const during=(row:Row)=>scope(row)&&Date.parse(str(row.created_at))>=start&&Date.parse(str(row.created_at))<=end
  const requests=t['model-usage'].filter(during),activeUsers=new Set(requests.map(r=>r.user_id)).size
  const publications=t.publications.filter(scope)
  // The fixture has one recorded interaction sample. New publications start without interactions.
  const observations=t.workInteractions??=[{publication_id:'publication-1',created_at:t.publications.find(r=>r.id==='publication-1')?.created_at,conversation_turns:8,likes:3,collections:2}]
  const works:Row[]=publications.filter(r=>{
    const tags=texts(object(object(r.snapshot).content).tags)
    return inScope(r,query,['kind'])&&(!query.get('author')||[r.account_name,r.account_id].some(x=>str(x).includes(query.get('author')!)))&&
      (!query.get('tag')||tags.includes(query.get('tag')!))&&(!query.get('moderation_status')||query.get('moderation_status')===(r.status==='published'?'approved':'taken_down'))&&
      (!query.get('push_q')||str(r.name).includes(query.get('push_q')!))&&(view!=='push'||r.status==='published')
  }).map(r=>{
    const samples=observations.filter(s=>s.publication_id===r.id&&Date.parse(str(s.created_at))>=start&&Date.parse(str(s.created_at))<=end)
    const turns=numberSum(samples,'conversation_turns'),likes=numberSum(samples,'likes'),collections=numberSum(samples,'collections')
    const multiplier=r.weight_expires_at&&Date.parse(str(r.weight_expires_at))<=Date.now()?1:Number(r.multiplier||1)
    return {...r,conversation_turns:turns,likes,collections,multiplier,heat:Math.round((turns+likes+collections)*multiplier),published_at:r.published_at||r.created_at,
      weight_audits:audits.filter(a=>a.publication_id===r.id),trend_7d:samples.map(s=>({...s,day:dateInChina(Date.parse(str(s.created_at)))}))}
  }).sort((a,b)=>b.heat-a.heat)
  const common:Row={range,period:{from:new Date(start).toISOString(),to:new Date(end).toISOString()},refreshed_at:new Date().toISOString(),refresh_interval_minutes:settings.interval_minutes}
  const features:Row[]=Array.from(groupBy(requests,r=>str(r.purpose)),([purpose,list])=>({feature:purpose,label:purpose==='user'?'用户对话':purpose,
    calls:list.length,users:new Set(list.map(r=>r.user_id)).size,successes:list.filter(r=>r.status==='settled').length,cancelled:0,failure_reasons:[]}))
  if(view==='works')return {...common,works}
  if(view==='push'){
    const index=Math.max(1,Number(query.get('push_page'))||1),size=Number(query.get('push_limit') || 20)
    return {...common,works:demoSort(works,query.get("sort")).slice((index-1)*size,index*size),push_page:index,push_page_size:size,push_total:works.length,push_has_more:index*size<works.length,can_write:true,audits}
  }
  if(view==='features')return {...common,features,trends:requests.map(r=>({feature:r.purpose,bucket:r.created_at,calls:1})),heatmap:[],}
  const series=requests.map(r=>({captured_at:r.created_at,logged_in_count:1,guest_count:0,active_sessions:1}))
  if(view==='realtime')return {...common,series,online:series.at(-1)??{},task_status:[],errors:[],latency:[]}
  const daily=Array.from(groupBy(requests,r=>dateInChina(Date.parse(str(r.created_at)))),([bucket,list])=>({bucket,users:new Set(list.map(r=>r.user_id)).size}))
  if(view==='users')return {...common,dau:daily,wau:daily,mau:daily,wau_latest:activeUsers,mau_latest:activeUsers,stickiness:activeUsers?1:null,cohorts:[],segments:[],sources:[]}
  const cards:Row[]=works.filter(w=>w.kind==='character'&&w.status==='published').map(w=>({...w,views:null,uses:w.conversation_turns}));
  const rank=(by:(row:Row)=>string)=>Array.from(groupBy(works,by),([name,list])=>({id:name,name,work_count:list.length,heat:numberSum(list,'heat')})).sort((a,b)=>b.heat-a.heat).slice(0,10)
  return {...common,kpis:{feature_calls:requests.length,online:series.length?1:0,online_peak:series.length?1:0,dau:activeUsers,new_users:(t.accounts||[]).filter(during).length,
    active_works:works.filter(w=>Number(w.conversation_turns)>0).length,api_success_rate:requests.length?requests.filter(r=>r.status==='settled').length/requests.length:null},
    online_series:series,feature_top:features,works_top:works.slice(0,10),cards_top:[...cards].sort((a,b)=>str(a.id).localeCompare(str(b.id))).slice(0,10),cards_top_by_usage:[...cards].sort((a,b)=>Number(b.uses)-Number(a.uses)||str(a.id).localeCompare(str(b.id))).slice(0,10),authors_top:rank(r=>str(r.account_name)),
    genres_top:rank(r=>texts(object(object(r.snapshot).content).tags)[0]||'未分类'),duration_buckets:[],funnel:[],alerts:[]}
}
function texts(v:unknown):string[] {return Array.isArray(v)?v.map(str):[]}
function dataAccess(ctx:DemoContext):Row|undefined {
  const {db:{tables:t},method,body}=ctx
  const [settings]=t.dataAccessSettings??=[{stats_interval_minutes:15,revision:0,updated_by:null,updated_at:new Date().toISOString()}]
  if(method==='GET')return settings
  if(method!=='PATCH')return
  const minutes=Number(body.stats_interval_minutes)
  if(!Number.isInteger(minutes)||minutes<1||minutes>1440)throw new DemoFailure('同步间隔须为 1 至 1440 分钟的整数。',400,'invalid_interval')
  if(settings.revision!==body.revision)throw new DemoFailure('数据接入设置已变更，请重新读取。',409,'revision_conflict')
  Object.assign(settings,{stats_interval_minutes:minutes,revision:Number(settings.revision)+1,updated_by:'root',updated_at:new Date().toISOString()})
  return settings
}
export function demoOverviewProduct(ctx:DemoContext):Row|undefined {
  const [name,section,detail]=ctx.segments
  if(name==='dashboard')return dashboard(ctx)
  if(name==='data-access'&&section==='settings')return dataAccess(ctx)
  if(name==='data-access'&&section==='status'&&ctx.method==='GET')return {checked_at:new Date().toISOString(),streams:[]}
  if(ctx.method!=='GET')return
  if(name==='overview')return systemOverview(ctx)
  if(name==='accounts'&&detail==='data-statistics')return statistics(ctx,section)
  if(name==='data-statistics'||name==='model-usage'&&section==='summary')return statistics(ctx)
}
