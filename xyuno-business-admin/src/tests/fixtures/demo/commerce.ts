import { demoSort } from "./report-sort";
import {operationPage} from './operation-sort'
import {demoAccountId,demoWallet} from './credit-wallet'
import {ensureSupportOrder,createCreditOrder,creditReceipt,demoCaseApproval} from './workflows'
import {customers,validateDemoToken} from './accounts'
import {grantMicrocredits} from '../../../live/domains/accounts/credit-grant-amount'
import {object,rows,str,type Row} from '../../../live/infra/api'
import {DemoFailure,page,type DemoContext,type DemoDb} from './state'

export {demoAccountId} from './credit-wallet'
export function seedOperations(db:DemoDb) {
  const at=new Date().toISOString()
  const shared={account_id:demoAccountId,account_name:'林间来信',tenant_id:'demo',created_at:at,updated_at:at,revision:1}
  const snapshot={name:'夜航来信',kind:'character',content:{introduction:'一位深夜电台主持人的故事。',identity:'电台主持人',opening:'今晚，你想聊些什么？',tags:['都市']}}
  const content={...shared,snapshot,work_id:'work-1',work_name:snapshot.name,name:snapshot.name,kind:'character',size_bytes:278,requested_visibility:'public',age_rating:'general',can_open_work_order:true}
  const seeds:Record<string,Row[]> = {
    reviews:[{...content,id:'review-1',status:'pending',work_order_id:'order-publication'}],
    publications:[{...content,id:'publication-1',work_id:'work-2',name:'山中来客',snapshot:{...snapshot,name:'山中来客'},status:'published',visibility:'public',publication_revision:1}],
    tickets:[{...shared,id:'ticket-1',subject:'无法提交作品审核',status:'open',is_read:false,can_create_work_order:true,can_open_work_order:true,messages:[{id:'ticket-message-1',author_role:'user',text:'我的角色卡一直停在送审页面，请帮助核查。',created_at:at,attachments:[]}]}],
    creators:[{...shared,id:'creator-1',status:'pending',statement:'希望分享原创角色和故事。',work_order_id:'order-creator',can_open_work_order:true}],
    reports:[{...shared,id:'report-1',target_id:'publication-1',target_type:'publication',reason:'请复核该作品的展示内容。',status:'open',work_order_id:'order-report',can_open_work_order:true}],
    catalog:[{...shared,id:'item-1',name:'星光会员',kind:'membership',price:5000000,config:{days:30,label:'月度会员'},enabled:true,share_bps:0}],
    activities:[{...shared,id:'activity-1',title:'首期创作者征集',description:'提交首部作品参加征集。',primary_reward:1000000,secondary_reward:500000,starts_at:at,enabled:true}],
    participations:[{...shared,id:'participation-1',activity_id:'activity-1',review_status:'pending',evidence:'已提交原创角色作品。'}],
    earnings:[{...shared,id:'earning-1',amount:2500000,status:'pending',order_id:'sale-1',available_at:at}],
    withdrawals:[{...shared,id:'withdrawal-1',amount:1000000,status:'pending',mode:'sandbox'}],
    prices:[{...shared,id:'price-1',model:'demo-chat',mode:'characters',enabled:true,input_price:5000,output_price:8000,unit_price:0,max_charge:1000000}],
    'model-usage':[{...shared,id:'usage-1',user_id:demoAccountId,request_id:'demo-request-1',model:'demo-chat',channel:'lingxin',purpose:'user',status:'settled',input_characters:320,output_characters:150,input_tokens:0,output_tokens:0,charged:2800,reserved:10000,released:7200}],
  }
  for(const [name,items] of Object.entries(seeds)) db.tables[name]??=items
}
function mustFind(rows:Row[],id:string|undefined) {
  const row=rows.find(r=>r.id===id)
  if(!row)throw new DemoFailure('找不到该演示记录。',404,'not_found')
  return row
}
function conflict(message:string):never {throw new DemoFailure(message,409,'revision_conflict')}
function demoCreditGrant(ctx:DemoContext, accountId:string) {
  const {db,method,segments,body,operationKey}=ctx;
  const actor=validateDemoToken(db,ctx.token);
  const requested=method==='GET' ? segments[3] : operationKey;
  if(!requested || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requested))
    throw new DemoFailure('需要有效的发放请求编号。');
  const account=customers(db).find(row=>row.id===accountId && row.product_status!=='deleted');
  if(!account)throw new DemoFailure('账号不存在。',404,'not_found');
  const legacy=db.tables['demo-credit-ledger']?.find(r=>!r.order_id && r.actor_id===actor.id && r.operation_id===requested);
  if(method==='GET'){
    const order=db.tables['work-orders']?.find(o=>o.source==='credit_grant' && o.account_id===accountId &&
      object(o.evidence).applicant_id===actor.id && object(o.evidence).operation_id===requested);
    if(order)return {found:true,result:creditReceipt(order)};
    return legacy?.account_id===accountId ? {found:true,result:{...object(legacy.receipt),legacy_direct:true}} : {found:false};
  }
  if(method!=='POST' || segments.length!==3)throw new DemoFailure('操作无效。');
  const amount=grantMicrocredits(str(body.amount)), reason=str(body.reason).trim();
  if(!reason || reason.length>200)throw new DemoFailure('请填写 1 至 200 字的发放原因。');
  if(legacy){
    if(legacy.account_id!==accountId || legacy.amount_microcredits!==amount || legacy.reason!==reason)
      throw new DemoFailure('请求已用于其他积分发放。',409,'idempotency_conflict');
    return {...object(legacy.receipt),legacy_direct:true};
  }
  if(account.product_status!=='active')throw new DemoFailure('只能为正常账号申请积分。',409,'account_unavailable');
  demoWallet(ctx,accountId);
  const evidence={account_id:accountId,account_name:object(account.display).name,tenant_id:account.tenant_id,
    upstream_user_id:account.upstream_user_id,operation_id:requested,applicant_id:actor.id,amount_microcredits:amount,reason};
  return creditReceipt(createCreditOrder(ctx,evidence));
}
export function demoCommerce(ctx:DemoContext):Row|undefined{
  const {segments,method,body,query,db}=ctx
  const [name,id,action]=segments
  const items=db.tables[name]
  const t=db.tables, at=new Date().toISOString()
  if(name==='accounts' && action==='credit-grants')return demoCreditGrant(ctx,id);
  if(name==='cdk'&&method==='POST'){
    if(!(Number(body.amount)>0)||body.max_uses!==1)throw new DemoFailure('兑换积分必须大于零，单码限用一次。')
    return {code:'DEMO-'+crypto.randomUUID().slice(0,12).toUpperCase(),amount:body.amount,max_uses:1}
  }
  if(name==='billing'&&method==='GET'){
    if(id==='request'){
      const r=t['model-usage'].find(r=>r.id===query.get('id')||r.id===query.get('usage_id')||r.request_id===query.get('request_id'))
      if(!r)throw new DemoFailure('未找到该笔演示账单。',404)
      return {...r,price:t.prices[0],usage:r,ledger:[{kind:'settle',amount:r.charged,created_at:r.created_at}]}
    }
    const {account,wallet,history}=demoWallet(ctx,query.get('account_id') || '');
    const executions = new URLSearchParams(query);
    executions.set('cursor',query.get('execution_cursor') || '');
    return {account:{id:account.id,tenant_id:account.tenant_id,display:account.display},can_grant:account.product_status==='active',wallet,ledger:page(demoSort(history.filter(row=>!query.get('ledger_kinds') || query.get('ledger_kinds')!.split(',').includes(str(row.kind))),query.get('ledger_sort')),query),executions:page(demoSort(t['model-usage'].filter(row=>row.account_id===account.id && ['status','channel'].every(k=>!query.get('execution_'+k) || query.get('execution_'+k)!.split(',').includes(str(row[k])))),query.get('execution_sort')),executions)}
  }
  if(name==='tickets'&&id){
    const row=mustFind(items,id)
    if(method==='GET'&&!action){row.is_read=true;return row}
    if(method==='POST'&&action==='ensure-review'){
      const order=ensureSupportOrder(ctx,row)
      row.work_order_id=order.id
      return {work_order_id:order.id,can_open_work_order:true}
    }
    if(method==='POST'&&action==='messages'){
      if(!String(body.text||'').trim())throw new DemoFailure('请填写回复内容。')
      const messages=Array.isArray(row.messages)?row.messages:[]
      row.messages=[...messages,{id:crypto.randomUUID(),author_role:'admin',text:body.text,created_at:at,attachments:[]}]
      Object.assign(row,{is_read:true,status:'answered',updated_at:at})
      return row
    }
  }
  if(!['tickets','reviews','publications','creators','reports','catalog','activities','participations','earnings','withdrawals','prices','model-usage'].includes(name))return
  if(method==='GET'&&!id){
    const result=items.filter(row=>{
      const search=(query.get('q')||'').toLowerCase()
      const requested=(query.get('statuses') ?? query.get('status') ?? '').split(',').filter(Boolean)
      for(const field of ['kind','enabled','age_rating','is_read','target_type']) {
        const values=query.get('filter_'+field)?.split(',');
        if(values && !values.includes(String(row[field]))) return false;
      }
      const visibility=query.get('visibilities')?.split(',')
      if(visibility && !visibility.includes('all') && !visibility.includes(String(row.requested_visibility))) return false
      if(search&&!Object.values(row).some(v=>typeof v==='string'&&v.toLowerCase().includes(search)))return false
      if(requested.length && !requested.includes('all') && !requested.some(value => value === 'ready'
        ? row.status==='pending' && Date.parse(String(row.available_at))<=Date.now() : value===(row.review_status??row.status))) return false
      return ['tenant_id','account_id','model','user_id','channel','request_id','kind'].every(k=>!query.get(k)||(k==='channel' ? query.get(k)!.split(',').includes(str(row[k])) : query.get(k)===row[k]))
    })
    if(name==='model-usage') {
      const names = new Map(customers(ctx.db).map(account => [account.id, account]));
      const keyword = (query.get('user_name') || '').trim().toLowerCase();
      const matches = result.flatMap(row => {
        const account = names.get(row.account_id);
        const name = account?.tenant_id === row.tenant_id ? str(object(account?.display).name).trim() : '';
        return name.toLowerCase().includes(keyword) ? [{...row,user_name:name || row.user_id}] : [];
      });
      return page(demoSort(matches,query.get('sort')),query);
    }
    return {...operationPage(name,['reviews','creators','reports','tickets'].includes(name) ? result.map(row=>demoCaseApproval(ctx,row)) : result,query),...(name==='prices'?{routes:items.map(r=>({model:r.model,enabled:true,channel:'lingxin'}))}:{})}
  }
  if(name==='publications'&&action==='stats'&&method==='GET'){mustFind(items,id);return {views:18,likes:4,copies:2,conversations:3}}
  if(method==='GET'&&id&&!action){
    const row=mustFind(items,id)
    return ['reviews','creators','reports','tickets'].includes(name) ? demoCaseApproval(ctx,row) : row
  }
  if(method==='POST'&&name==='prices'&&!id){
    const row=items.find(r=>r.model===body.model)
    if((row?.revision??0)!==body.revision)conflict('价格版本已变化，请刷新。')
    const updated={...body,revision:Number(body.revision)+1,updated_at:at}
    if(row)Object.assign(row,updated);else items.unshift({...updated,id:crypto.randomUUID()})
    return updated
  }
  if(['catalog','activities'].includes(name)){
    if(method==='POST'&&!id){const row={...body,id:crypto.randomUUID(),created_at:at,updated_at:at,revision:1};items.unshift(row);return row}
    if(method==='PATCH'&&id&&!action){
      const row=mustFind(items,id)
      if(name==='catalog'&&body.kind&&body.kind!==row.kind)throw new DemoFailure('不能修改已有商品类型。')
      if(name==='activities'&&t.participations.some(r=>r.activity_id===id)&&['primary_reward','secondary_reward'].some(k=>body[k]!==undefined&&body[k]!==row[k]))conflict('已有参与记录，不能更改活动奖励。')
      Object.assign(row,body,{updated_at:at,revision:Number(row.revision)+1});return row
    }
  }
  if(method==='POST'&&id){
    const r=mustFind(items,id)
    if(['creators','reviews','reports'].includes(name))throw new DemoFailure('请在关联审核工单中完成检查并提交决定。',409,'work_order_required')
    if(name==='publications'&&action==='takedown'){
      if(r.status!=='published'||r.publication_revision!==body.revision)conflict('发布状态已变化，请刷新。')
      if(!String(body.reason||'').trim())throw new DemoFailure('请填写下架原因。')
      Object.assign(r,{status:'withdrawn',reason:body.reason,publication_revision:Number(r.publication_revision)+1})
    }else if(name==='earnings'&&action==='settle'){
      if(r.status!=='pending'||Date.parse(String(r.available_at))>Date.now())conflict('该收益当前不可结算。')
      Object.assign(r,{status:'settled',settled_at:at})
    }else if(['withdrawals','participations'].includes(name)&&action==='decision'){
      const key=name==='participations'?'review_status':'status'
      if(r[key]!=='pending')conflict('该申请已处理。')
      if(!['approved','rejected'].includes(String(body.status)))throw new DemoFailure('审核结论无效。')
      if(body.status==='rejected'&&!String(body.reason||'').trim())throw new DemoFailure('请填写驳回原因。')
      Object.assign(r,{[key]:name==='withdrawals'&&body.status==='approved'?'completed':body.status,reason:body.reason,review_reason:body.reason})
    }else return
    r.updated_at=at;return r
  }
}
