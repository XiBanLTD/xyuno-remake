import {applyApprovedCredit} from './credit-wallet'
import {operationPage} from './operation-sort'
import {demoWorkload} from './workload'
import {object, rows, str, type Row} from '../live/api'
import {DemoFailure, page, type DemoContext} from './state'

const actor = {actor_id:'root', actor_tenant_id:null, can_manage:true, can_suspend:true}
const names:Record<string,string> = {publication:'作品发布审核',creator:'创作者申请',report:'举报处理',generation:'生成内容审核',support:'客服工单审核',credit_grant:'积分发放申请'}
const actions:Record<string,string[]> = {publication:['publish'], creator:['approve'], report:['none','hide'], generation:['release'], support:['resolve'],credit_grant:['grant_credit']}
const sources:Record<string,string> = {publication:'reviews',creator:'creators',report:'reports',support:'tickets'}
const now = () => new Date().toISOString()
const texts = (v:unknown):string[] => Array.isArray(v) ? v.map(str) : []
function requireState(ok: unknown, message:string):asserts ok {
  if (!ok) throw new DemoFailure(message, 409, 'invalid_state')
}
function detail(list:Row[], id:string) {
  const row=list.find(r=>r.id===id)
  if (!row) throw new DemoFailure('未找到该记录。',404,'not_found')
  return row
}
export function demoOrderApproval(order:Row):Row {
  const decision=order.conclusion==='approved'
    ? rows(order.history).filter(entry=>entry.event==='decide'&&entry.conclusion==='approved').at(-1) : undefined
  return {...order,approved_at:decision?.at ?? null}
}
export function demoCaseApproval(ctx:DemoContext,row:Row):Row {
  const order=ctx.db.tables['work-orders']?.find(order=>order.id===row.work_order_id)
  return {...row,approved_at:order ? demoOrderApproval(order).approved_at : null}
}
function history(order:Row, event:string, data:Row={}) {
  order.history=[...rows(order.history),{event,actor:'root',at:now(),...data}]
}
function config(source:string):Row {
  return {name:names[source], reviewers:['root'], actions:actions[source], reasons:['材料不完整','与申请内容不符'],
    checks:[{id:'evidence',title:'核对提交材料',description:'查看本轮申请及材料快照。',required:true}]}
}
// Same rule as the Business trigger: rotating flows give each round to the next candidate by ID.
function nextReviewer(flow:Row,people:string[]) {
  const sorted=[...people].sort(),last=str(flow.last_assignee)
  const chosen=sorted.find(id=>!last||id>last)??sorted[0]
  flow.last_assignee=chosen
  return chosen
}
function assignment(flow:Row|undefined,cfg:Row) {
  const people=texts(cfg.reviewers)
  if(!flow) return {state:'unconfigured',assignee:null,strategy:undefined}
  if(people.length===1) return {state:'assigned',assignee:people[0],strategy:undefined}
  if(cfg.assignment==='round_robin') return {state:'assigned',assignee:nextReviewer(flow,people),strategy:'round_robin'}
  return {state:'available',assignee:null,strategy:undefined}
}
function domainOf(source:string) {return ['generation','publication'].includes(source)?'review':source}
function createOrder(ctx:DemoContext, source:string, record:Row, id:string, evidence:Row):Row {
  const flow=ctx.db.tables.workflows.find(f=>f.enabled&&f.source===source&&f.tenant_id===record.tenant_id)
  const cfg=structuredClone(object(flow?.published)), assigned=assignment(flow,cfg)
  const order:Row={id,source,domain:domainOf(source),case_id:record.id,tenant_id:record.tenant_id,account_id:record.account_id,
    attempt_id:id+':1',revision:1,version:flow?.version??0,config:cfg,evidence:structuredClone(evidence),
    display_title:record.name||record.subject||names[source],created_at:now(),
    state:assigned.state,assignee:assigned.assignee}
  history(order,'received')
  if(order.assignee)history(order,'assigned',{assignee:order.assignee,...(assigned.strategy?{strategy:assigned.strategy}:{})})
  ctx.db.tables['work-orders'].push(order)
  return order
}
function seed(ctx:DemoContext) {
  const t=ctx.db.tables
  if(t.workflows) return
  t.workflows=['publication','creator','report','support'].map(source=>{
    const cfg=config(source)
    return {id:'flow-'+source,tenant_id:'demo',source,domain:domainOf(source),enabled:true,revision:1,version:1,draft:cfg,published:structuredClone(cfg)}
  })
  t['work-orders']=[]
  for(const source of ['publication','creator','report']){
    const record=t[sources[source]][0]
    createOrder(ctx,source,record,str(record.work_order_id),{...record,target_account_id:source==='report'?t.publications.find(p=>p.id===record.target_id)?.account_id:undefined})
  }
  createOrder(ctx,'generation',{id:'generated-1',name:'对话片段审核',tenant_id:'demo',account_id:'demo-account-1'},'order-generation',
    {input_text:'请写一段月夜的场景。',generated_text:'月光落在树梢，林间的小径安静下来。'})
}
export function creditReceipt(order:Row) {
  const evidence=object(order.evidence);
  return {account_id:order.account_id,operation_id:evidence.operation_id,work_order_id:order.id,work_order_state:order.state,
    amount_microcredits:evidence.amount_microcredits,reason:evidence.reason};
}
export function createCreditOrder(ctx:DemoContext,evidence:Row) {
  seed(ctx);
  const id=crypto.randomUUID();
  return createOrder(ctx,'credit_grant',{...evidence,id},id,evidence);
}
export function ensureSupportOrder(ctx:DemoContext,ticket:Row):Row {
  seed(ctx)
  requireState(ticket.status!=='closed','客服工单已关闭。')
  const orders=ctx.db.tables['work-orders']
  const existing=orders.find(o=>o.source==='support'&&o.case_id===ticket.id&&o.attempt_id===ticket.review_attempt_id)
  if(existing) return {...existing,...actor}
  const order=createOrder(ctx,'support',ticket,'order-'+crypto.randomUUID(),{subject:ticket.subject,ticket_status:ticket.status,messages:ticket.messages||[]})
  Object.assign(ticket,{work_order_id:order.id,review_attempt_id:order.attempt_id,can_open_work_order:true})
  return {...order,...actor}
}
function inQueue(o:Row,q:string|null) {
  switch(q) {
    case 'team': return ['unconfigured','assigned','available'].includes(str(o.state))
    case 'mine': return o.state==='assigned'&&o.assignee==='root'
    case 'available': return o.state==='available'&&texts(object(o.config).reviewers).includes('root')
    case 'exception': return ['unknown','failed','insufficient','executing'].includes(str(o.state))
    case 'unassigned': return o.state==='unconfigured'
    case 'completed': return o.state==='completed'
    default:return true
  }
}
function checkRevision(row:Row,b:Row) {
  if(Number(row.revision)!==b.revision)throw new DemoFailure('记录已变化，请刷新。',409,'revision_conflict')
}
function summary(orders:Row[], q:string):Row {
  const counts:Row={}
  for(const source of Object.keys(names))counts[source]=orders.filter(o=>o.source===source&&inQueue(o,q)).length
  return counts
}
const shanghaiDay=(value:number)=>new Date(value+8*3600_000).toISOString().slice(0,10)
function orderEvents(orders:Row[]):Row[] {
  return orders.flatMap(order=>rows(order.history).map((h):Row=>({...h,title:order.display_title,order_id:order.id})))
    .sort((a,b)=>str(b.at).localeCompare(str(a.at)))
}
const ownActions=(events:Row[])=>events.filter(h=>h.actor==='root'&&['claim','assign','check','check_issue','check_resolved','decide'].includes(str(h.event)))
const ownershipEvents=['received','configured','assigned','claim','assign','decide','superseded','completed']
/** One row per Beijing day: work held at the end of the day and distinct orders handled during it. */
function dailyTrend(orders:Row[],days:string[]):Row[] {
  const recent=ownActions(orderEvents(orders))
  return days.map(date=>{
    const pending=orders.filter(order=>{
      const latest=rows(order.history).filter(h=>ownershipEvents.includes(str(h.event))&&shanghaiDay(Date.parse(str(h.at)))<=date).at(-1)
      return latest && (latest.event==='claim' ? latest.actor==='root' : latest.assignee==='root')
    }).length
    const handled=new Set(recent.filter(h=>['check','check_issue','check_resolved','decide'].includes(str(h.event))
      &&shanghaiDay(Date.parse(str(h.at)))===date).map(h=>h.order_id)).size
    return {day:date,pending,handled}
  })
}
const isDay=(value:string|null):value is string=>!!value&&/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))
function rangeTrend(orders:Row[],query:URLSearchParams):Row {
  const from=query.get('from'),to=query.get('to'),yesterday=shanghaiDay(Date.now()-86400_000)
  requireState(isDay(from)&&isDay(to)&&from<=to&&to<=yesterday,'请选择截至昨日的有效日期范围。')
  const span=Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400_000)+1
  requireState(span<=31,'日期范围最多 31 天。')
  return {from,to,trend:dailyTrend(orders,Array.from({length:span},(_,i)=>shanghaiDay(Date.parse(from+'T00:00:00Z')+i*86400_000-8*3600_000)))}
}
function workbench(orders:Row[]):Row {
  const mine=orders.filter(o=>inQueue(o,'mine')),available=orders.filter(o=>inQueue(o,'available'))
  const events=orderEvents(orders)
  const recent=ownActions(events)
  const day=shanghaiDay
  const nowMs=Date.now()
  const yesterday=day(nowMs-86400_000), past=recent.filter(e=>day(Date.parse(str(e.at)))===yesterday)
  const count=(list:Row[])=>new Set(list.map(h=>h.order_id)).size
  const messages=events.filter(h=>h.event==='assigned'&&h.assignee==='root'||h.event==='assign'&&(h.assignee==='root'||h.previous==='root'))
    .map((h):Row=>({...h,event:h.event==='assign'?(h.assignee==='root'?'transferred_in':'transferred_out'):h.event}))
  const handled=(events:Row[])=>count(events.filter(e=>['check','check_issue','check_resolved','decide'].includes(str(e.event))))
  const trend=dailyTrend(orders,Array.from({length:7},(_,i)=>day(nowMs-(7-i)*86400_000)))
  return {trend,mine:mine.map(demoOrderApproval),available:available.map(demoOrderApproval),mine_count:mine.length,available_count:available.length,recent,messages,
    yesterday:{date:yesterday,claimed:count(past.filter(h=>h.event==='claim')),assigned:count(messages.filter(e=>day(Date.parse(str(e.at)))===yesterday&&e.event!=='transferred_out')),
      handled:handled(past),reviewed:count(past.filter(h=>h.event==='decide')),
      ...Object.fromEntries(['approved','rejected','upheld','dismissed'].map(c=>[c,count(past.filter(h=>h.conclusion===c))]))}}
}
function activeReviewer(ctx:DemoContext,id:string,tenant:unknown) {
  return (ctx.db.tables.adminUsers||[]).some(u=>u.id===id&&!u.disabled&&(u.role==='superadmin'||u.tenant_id===tenant))
}
function workflow(ctx:DemoContext):Row|undefined {
  const {db,segments:[,id,op],body,method,query}=ctx
  const flows=db.tables.workflows
  const scopes = [...new Set(flows.map(f=>str(f.tenant_id)))]
  const createTenant = scopes.length===1 ? scopes[0] : null
  if(method==='GET'&&!id) return {...page(flows,query),...actor,create_tenant_id:createTenant}
  if(method!=='POST') return
  if(!id){
    const tenant = body.tenant_id ?? createTenant
    requireState(names[str(body.source)]&&tenant&&str(object(body.config).name).trim(),'请填写流程名称、来源和租户。')
    requireState(!flows.some(f=>f.tenant_id===tenant&&f.source===body.source),'该租户已配置此来源流程。')
    const row={id:crypto.randomUUID(),domain:domainOf(str(body.source)),source:body.source,tenant_id:tenant,draft:body.config,enabled:false,revision:1,version:0}
    flows.unshift(row); return row
  }
  const row=detail(flows,id)
  checkRevision(row,body)
  if(op==='draft') row.draft=structuredClone(body.config)
  else if(op==='disable')row.enabled=false
  else if(op==='publish') {
    const cfg=object(row.draft),people=texts(cfg.reviewers),allowed=texts(cfg.actions)
    requireState(people.length&&people.every(id=>activeReviewer(ctx,id,row.tenant_id)),'请选择有效且可处理本租户工单的审核人员。')
    requireState(allowed.length&&allowed.every(action=>(row.source==='report'?['none','hide','suspend','hide_suspend','reject_review']:actions[str(row.source)]).includes(action)),'处置动作与来源不匹配。')
    row.published=structuredClone(cfg); row.enabled=true; row.version=Number(row.version)+1
    for(const o of db.tables['work-orders'].filter(o=>o.state==='unconfigured'&&o.tenant_id===row.tenant_id&&o.source===row.source)){
      const assigned=assignment(row,cfg)
      Object.assign(o,{config:structuredClone(cfg),version:row.version,state:assigned.state,assignee:assigned.assignee,revision:Number(o.revision)+1})
      history(o,'configured')
      if(o.assignee)history(o,'assigned',{assignee:o.assignee,...(assigned.strategy?{strategy:assigned.strategy}:{})})
    }
  } else return
  row.revision=Number(row.revision)+1
  return row
}
function executeCredit(ctx:DemoContext,order:Row) {
  try {
    order.result=applyApprovedCredit(ctx,order,'root');
    order.state='completed';order.error=null;
  } catch(e) {
    if(!(e instanceof DemoFailure))throw e;
    order.error=e.message;order.state='failed';order.result=null;
  }
  history(order,str(order.state));
}
function decide(ctx:DemoContext,o:Row) {
  const {body,db:{tables:t}}=ctx
  const positive=body.conclusion==='approved'||body.conclusion==='upheld',report=o.source==='report'
  requireState((report?['upheld','dismissed']:['approved','rejected']).includes(str(body.conclusion)),'请选择有效结论。')
  const reason=str(body.reason).trim()
  requireState((positive&&!report&&o.source!=='support')||reason,'请填写处理原因。')
  const cfg=object(o.config), checks=rows(cfg.checks)
  const lastChecks=new Map(rows(o.history).filter(e=>e.check_id).map(e=>[e.check_id,e.event]))
  requireState(!positive||!checks.some(c=>lastChecks.get(c.id)==='check_issue'||c.required&&!lastChecks.has(c.id)),'请先处理检查项。')
  const action=report?(positive?str(body.action):'none'):positive?actions[str(o.source)][0]:'reject'
  if(positive)requireState(texts(cfg.actions).includes(action),'流程没有启用此动作。')
  const row=sources[str(o.source)]?detail(t[sources[str(o.source)]],str(o.case_id)):undefined
  if(row) requireState(row.work_order_id===o.id,'此来源轮次已失效。')
  if(o.source==='credit_grant'){
    Object.assign(o,{conclusion:body.conclusion,action,reason,state:positive?'executing':'completed'});
    history(o,'decide',{conclusion:o.conclusion,reason});
    if(positive)executeCredit(ctx,o);
    return;
  }else if(o.source==='support'&&row){
    requireState(row.status!=='closed'&&row.review_attempt_id===o.attempt_id,'客服审核轮次已变化。')
    row.status='closed'
    row.messages=[...rows(row.messages),{id:crypto.randomUUID(),author_role:'admin',text:(positive?'审核通过：':'审核未通过：')+reason,created_at:now()}]
  }else if(report&&row){
    requireState(row.status==='open','举报已处理。')
    const ev=object(o.evidence)
    if(['hide','hide_suspend'].includes(action)){
      const target=detail(t.publications,str(ev.target_id))
      requireState(target.status==='published','目标作品已下架。')
      Object.assign(target,{status:'withdrawn',reason,publication_revision:Number(target.publication_revision)+1})
    }
    if(action.includes('suspend')){
      const account=detail(t.accounts||[],str(ev.target_account_id))
      requireState(account.tenant_id===o.tenant_id,'被举报账号的租户不匹配。')
      account.product_status='suspended'
    }
    if(action==='reject_review')requireState(false,'本轮没有关联的待审作品。')
    Object.assign(row,{status:'resolved',conclusion:body.conclusion,resolution:reason,action})
  }else if(row){
    requireState(row.status==='pending','来源申请已处理。')
    Object.assign(row,{status:body.conclusion,reason})
    if(o.source==='publication'&&positive){
      const publication={...row,snapshot:structuredClone(object(object(o.evidence).snapshot)),id:'publication-'+crypto.randomUUID(),status:'published',visibility:'public',age_rating:body.age_rating||'unrated',publication_revision:1,published_at:now()}
      t.publications.unshift(publication)
      row.publication_id=publication.id
    }
  } else if(positive)requireState(str(object(o.evidence).generated_text).trim(),'缺少可发放的生成结果。')
  Object.assign(o,{conclusion:body.conclusion,action,reason,state:'completed',result:{status:'applied',action}})
  history(o,'decide',{conclusion:o.conclusion,reason});history(o,'completed')
}
export function demoWorkflowsProduct(ctx:DemoContext):Row|undefined {
  const {db,segments:[name,id,op],query,body,method}=ctx
  if(!['work-orders','workflows'].includes(name))return
  seed(ctx)
  if(name==='workflows')return workflow(ctx)
  const orders=db.tables['work-orders']
  if(method==='GET'){
    if(id==='workload')return demoWorkload(orders,query,op)
    if(id==='summary')return {...actor,mine:summary(orders,'mine'),team:summary(orders,'team'),
      ...Object.fromEntries([['unassigned','unassigned'],['available','available'],['exception','exception']].map(([k,q])=>[k,orders.filter(o=>inQueue(o,q)).length]))}
    if(id==='workbench'&&op==='trend')return rangeTrend(orders,query)
    if(id==='workbench')return workbench(orders)
    if(id)return {...demoOrderApproval(detail(orders,id)),...actor}
    return {...operationPage('work-orders',orders.map(demoOrderApproval).filter(o=>inQueue(o,query.get('queue'))&&(!query.get('states')||query.get('states')!.split(',').includes(String(o.state)))&&(!query.get('conclusions')||query.get('conclusions')!.split(',').includes(String(o.conclusion||'undecided')))&&['domain','source','tenant_id'].every(k=>!query.get(k)||o[k]===query.get(k))),query),...actor}
  }
  if(method!=='POST'||!id)return
  const o=detail(orders,id)
  checkRevision(o,body)
  if(op==='claim'){
    requireState(inQueue(o,'available'),'工单不可领取。')
    o.state='assigned';o.assignee='root';history(o,'claim')
  } else if(op==='assign'){
    requireState(['assigned','available'].includes(str(o.state))&&body.reason&&activeReviewer(ctx,str(body.assignee),o.tenant_id),'请选择有效审核人员并填写转派原因。')
    const previous=o.assignee
    o.state='assigned';o.assignee=body.assignee;history(o,'assign',{reason:body.reason,previous,assignee:o.assignee})
  } else if(op==='check'||op==='decide'){
    requireState(inQueue(o,'mine'),'请先领取当前工单。')
    if(op==='decide')decide(ctx,o)
    else{
      requireState(rows(object(o.config).checks).some(c=>c.id===body.check_id),'检查项不存在。')
      const previous=rows(o.history).filter(e=>e.check_id===body.check_id).at(-1)
      requireState(body.outcome!=='issue'||str(body.reason).trim(),'请填写问题说明。')
      history(o,body.outcome==='issue'?'check_issue':previous?.event==='check_issue'?'check_resolved':'check',{check_id:body.check_id,reason:body.reason})
    }
  } else if(op==='reconcile'){
    requireState(['executing','unknown','failed'].includes(str(o.state)),'此工单无需核实。')
    if(o.source==='credit_grant' && o.conclusion==='approved' && o.assignee==='root')executeCredit(ctx,o);
    else throw new DemoFailure('本地演示没有找到可证明执行成功的回执。',409,'invalid_state')
  } else return
  o.revision=Number(o.revision)+1
  return {...demoOrderApproval(o),...actor}
}
