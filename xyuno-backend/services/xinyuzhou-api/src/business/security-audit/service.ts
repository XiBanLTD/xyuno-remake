import {auditExportLimit,recordAuditCsv,userAuditCsv} from './csv.js';
import {auditDimensions} from '../../shared/security-audit-results.js';
import {createHash} from 'node:crypto';
import {BusinessError,fields,requireValue} from '../rules.js';
import type {AuditRecord,AuditScope,AuditStore,ScanReader,AuditFilter,AuditLinkReader,AuditPeriod,AuditState,AuditDimension,AuditScenario,AuditUserFilter} from '../ports/security-audit.js';
type Actor={id:string;role:string;tenant_id?:string|null};
export const auditCoverage={resource_type:'multiModal',services:'供应商返回的 AI 护栏历史结果',time_zone:'Asia/Shanghai（查询采用中国标准时间；供应商文档未明确边界包含性）',content:'供应商可能不返回原文',association:'仅按已验证的供应商请求 ID 关联；未匹配记录保留为未关联',enforcement:'检出风险及处置建议不代表本地实际拦截',lag_seconds:120,overlap_seconds:120,card_content_supported:false,card_context:'卡片关联仅表示检测请求来自该卡片的会话，不等于卡片内容已审核'};
export class SecurityAudit {
 constructor(private readonly store:AuditStore,private readonly reader:ScanReader,private readonly links?:AuditLinkReader){}
 private scope(actor:Actor):AuditScope {requireValue(['superadmin','admin','dealer','reviewer'].includes(actor.role),'permission_denied','没有安全审计读取权限。','forbidden');requireValue(actor.role==='superadmin'||actor.tenant_id,'tenant_required','当前身份没有租户范围。','forbidden');return {superadmin:actor.role==='superadmin',...(actor.role!=='superadmin'?{tenant_id:actor.tenant_id!}:{})};}
 private root(actor:Actor){requireValue(actor.role==='superadmin','permission_denied','只有超级管理员可以管理审核接入。','forbidden');}
 async settings(actor:Actor){this.root(actor);const [state,dataset]=await Promise.all([this.store.read(),this.store.statistics()]);return {...state,state,dataset,sync_trend:dataset.sync_trend,credential_configured:this.reader.configured(),region:'cn-shanghai',resource_type:'multiModal',health:auditSyncHealth(state,this.reader.configured()),coverage:auditCoverage};}
 async change(actor:Actor,body:unknown){this.root(actor);fields(body,['revision','enabled','start_at','interval_minutes','schedule_mode','daily_time']);requireValue(Number.isSafeInteger(body.revision)&&Number(body.revision)>=0,'revision_required','缺少设置版本。');requireValue(typeof body.enabled==='boolean','invalid_enabled','启用状态无效。');requireValue(typeof body.start_at==='string'&&Number.isFinite(Date.parse(body.start_at))&&Date.parse(body.start_at)<=Date.now(),'invalid_start','请选择有效的历史起始时间。');requireValue(Number.isInteger(body.interval_minutes)&&Number(body.interval_minutes)>=1&&Number(body.interval_minutes)<=1440,'invalid_interval','同步间隔须为 1 至 1440 分钟。');requireValue(body.schedule_mode===undefined||body.schedule_mode==='interval'||body.schedule_mode==='daily','invalid_schedule','同步模式无效。');requireValue(body.daily_time===undefined||typeof body.daily_time==='string'&&/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(body.daily_time),'invalid_daily_time','每日同步时间须为北京时间 HH:mm。');requireValue(body.schedule_mode!=='daily'||body.daily_time!==undefined,'invalid_daily_time','请选择每日同步时间。');requireValue(!body.enabled||this.reader.configured(),'credentials_required','服务端尚未配置阿里云只读凭据。','unavailable');const saved=await this.store.change({revision:body.revision as number,enabled:body.enabled,start_at:body.start_at,interval_minutes:body.interval_minutes as number,schedule_mode:body.schedule_mode as 'interval'|'daily'|undefined,daily_time:body.daily_time as string|undefined},actor.id);requireValue(saved,'revision_conflict','设置已变更或同步正在执行，请刷新后重试。','conflict');return this.settings(actor);}
 async connection(actor:Actor){this.root(actor);this.credentials();const end=new Date(Date.now()-120000).toISOString();const page=await this.reader.read({start:new Date(Date.parse(end)-1000).toISOString(),end,page:1,page_size:1});return {connected:true,checked_at:new Date().toISOString(),query_request_id:page.query_request_id};}
 private credentials(){requireValue(this.reader.configured(),'credentials_required','服务端尚未配置阿里云只读凭据。','unavailable');}
 async sync(actor?:Actor){if(actor)this.root(actor);if(!this.reader.configured()){if(actor)this.credentials();return {processed:0,status:'not_configured',watermark:null};}const lease=await this.store.claim(!!actor);if(!lease)return {processed:0,status:'idle',watermark:(await this.store.read()).watermark};try {const page=await this.reader.read({start:lease.start,end:lease.end,page:lease.page,page_size:100});if(page.total>=50000){const span=Date.parse(lease.end)-Date.parse(lease.start);requireValue(span>1000,'window_capacity_exceeded','同一秒记录达到查询上限，需人工核实完整性。','unavailable');await this.store.shrink(lease,new Date(Date.parse(lease.start)+Math.max(1000,Math.floor(span/2000)*1000)).toISOString());return {processed:0,status:'window_split',watermark:lease.state.watermark};}const items=page.items.map(normalizeAuditRecord);
 const ids=[...new Set(items.map(item=>item.bailian_request_id).filter((id):id is string=>!!id))];
 if(this.links&&ids.length){const linked=await this.links(ids);const unique=new Map(linked.map(link=>[link.bailian_request_id,link]));for(const item of items){const match=item.bailian_request_id?unique.get(item.bailian_request_id):undefined;if(match){item.account_id=match.account_id;item.tenant_id=match.tenant_id;item.card_id=match.card_id;item.conversation_id=match.conversation_id;item.link_evidence=match.evidence;}}}
 const last=lease.page*100>=page.total;requireValue(items.length===Math.max(0,Math.min(100,page.total-(lease.page-1)*100)),'incomplete_provider_page','供应商分页结果不完整。','upstream');await this.store.finish(lease,items,last);return {processed:items.length,status:last?'window_complete':'page_complete',watermark:(await this.store.read()).watermark};}catch(error){const code=error instanceof BusinessError?error.code:'scan_sync_failed';await this.store.fail(lease,code);throw error;}}
 list(actor:Actor,filter:AuditFilter){return this.store.list(this.scope(actor),filter);}
 async detail(actor:Actor,id:string){const item=await this.store.detail(this.scope(actor),id);requireValue(item,'record_not_found','审核记录不存在。','missing');return item;}
 async dashboard(actor:Actor,dimension='all',scenario='all',startDate?:string,endDate?:string){
 const scope=this.scope(actor),period=auditDashboardPeriod(new Date(),startDate,endDate);
 requireValue(dimension==='all'||auditDimensions.some(item=>item.id===dimension),'invalid_dimension','检测维度无效。');
 requireValue(['all','input','output','card'].includes(scenario),'invalid_scenario','审核场景无效。');
 const projection=await this.store.dashboard(scope,period,dimension as AuditDimension,scenario as AuditScenario);
 const {observed_start,observed_end,with_content_count,missing_content_count,invalid_scan_result_count,...metrics}=projection;
 const state=scope.superadmin?await this.store.read():undefined;
 const configured=this.reader.configured();
 const dataset=await this.store.statistics(period,scope);

 return {...metrics,dataset,period,selected_dimension:dimension,selected_scenario:scenario,scenario_available:true,navigation_scope:{stages:'period_tenant_dimension',dimensions:'period_tenant'},risk_rate:projection.total?projection.risk_count/projection.total:null,association_rate:projection.total?projection.linked_count/projection.total:null,
 sources:[{id:'local_card_publication_review',name:'发布审核',total:projection.stages.find(item=>item.id==='card')?.total??0,risk_count:null},{id:'aliyun_ai_guardrail',name:'阿里云 AI 护栏',total:scenario==='card'?null:projection.total,risk_count:scenario==='card'?null:projection.risk_count}],
 ...(scenario==='card'?{risk_count:null,risk_rate:null}:{}),
 ...(state?{state,health:auditSyncHealth(state,configured)}:{}),
 coverage:{...auditCoverage,observed_start,observed_end,with_content_count,missing_content_count,invalid_scan_result_count}};
}
 async exportRecords(actor:Actor,filter:AuditFilter){
  const result=await this.store.exportRecords(this.scope(actor),filter,auditExportLimit);
  requireValue(result.total<=auditExportLimit,'export_limit_exceeded','导出最多支持 5000 条，请缩小筛选范围。','unprocessable');
  return recordAuditCsv(result.items);
 }
 async exportUsers(actor:Actor,filter:AuditUserFilter,startDate?:string,endDate?:string){
  const result=await this.store.exportUsers(this.scope(actor),auditDashboardPeriod(new Date(),startDate,endDate),filter,auditExportLimit);
  requireValue(result.total<=auditExportLimit,'export_limit_exceeded','导出最多支持 5000 个账号，请缩小筛选范围。','unprocessable');
  return userAuditCsv(result.items);
 }
 async users(actor:Actor,filter:AuditUserFilter={page:1,page_size:25,q:'',risk:'all'},startDate?:string,endDate?:string){
  const period=auditDashboardPeriod(new Date(),startDate,endDate),scope=this.scope(actor),result=await this.store.users(scope,period,filter);
  return {...result,summary_trend:result.summary_trend.map(point=>({...point,unlinked_count:scope.superadmin?point.unlinked_count:undefined})),summary_comparison:{...result.summary_comparison,unlinked_count:scope.superadmin?result.summary_comparison.unlinked_count:undefined},summary:{...result.summary,unlinked_count:scope.superadmin?result.summary.unlinked_count:undefined},visibility:{unlinked:scope.superadmin},period};
 }
 async user(actor:Actor,accountId:string,tenantId?:string,startDate?:string,endDate?:string){
  const scope=this.scope(actor),period=auditDashboardPeriod(new Date(),startDate,endDate);
  requireValue(accountId.length>0&&accountId.length<=160&&!accountId.includes('\0'),'invalid_account','账号标识无效。');
  const tenant=tenantId??scope.tenant_id;
  requireValue(typeof tenant==='string'&&tenant.length>0&&tenant.length<=160&&!tenant.includes('\0'),'tenant_required','请选择对应租户的账号。');
  const detail=await this.store.user(scope,period,accountId,tenant);
  requireValue(detail,'user_audit_not_found','该账号没有可访问的关联检测记录。','missing');
  return {...detail,period};
 }
}
function string(raw:Record<string,unknown>,key:string){return typeof raw[key]==='string'?raw[key] as string:null;}
export function normalizeAuditRecord(raw:Record<string,unknown>):AuditRecord {
 const request=string(raw,'RequestId'),service=string(raw,'ServiceCode'),time=string(raw,'RequestTime');
 requireValue(request&&service&&time,'invalid_provider_record','供应商记录缺少检测 ID、服务或时间，未推进同步水位。','upstream');
 const parsed=Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time)?time.replace(' ','T')+'+08:00':time);
 requireValue(Number.isFinite(parsed),'invalid_provider_record','供应商记录时间无效。','upstream');
 return {id:createHash('sha256').update(JSON.stringify([request,service])).digest('hex'),detection_request_id:request,service_code:service,request_time:new Date(parsed).toISOString(),bailian_request_id:string(raw,'BailianRequestId'),data_id:string(raw,'DataId'),provider_account_id:string(raw,'AccountId'),risk_level:string(raw,'RiskLevel'),labels:string(raw,'Labels'),suggestion:string(raw,'Suggestion'),content:string(raw,'Content'),scan_result:string(raw,'ScanResult'),raw,account_id:null,tenant_id:null,card_id:null,conversation_id:null,link_evidence:null};
}

export function auditDashboardPeriod(now=new Date(),startDate?:string,endDate?:string):AuditPeriod {
 const chinaDay=new Date(now.getTime()+8*3600000).toISOString().slice(0,10);
 const today=Date.parse(chinaDay+'T00:00:00+08:00');
 let start=today-29*86400000,end=today+86400000;
 if(startDate!==undefined||endDate!==undefined){
  requireValue(startDate!==undefined&&endDate!==undefined,'invalid_date_range','开始和结束日期须同时提供。');
  const parse=(value:string)=>{const timestamp=Date.parse(value+'T00:00:00+08:00');requireValue(/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(timestamp)&&new Date(timestamp+8*3600000).toISOString().slice(0,10)===value,'invalid_date_range','请选择有效的日期。');return timestamp;};
  start=parse(startDate!);end=parse(endDate!)+86400000;
  requireValue(start<end&&end<=today+86400000&&(end-start)/86400000<=90,'invalid_date_range','日期范围须为过去至今天的 1 至 90 天。');
 }
 return {days:(end-start)/86400000,time_zone:'Asia/Shanghai',start_at:new Date(start).toISOString(),end_at:new Date(end).toISOString(),grain:'day',counting_unit:'scan_record'};
}

function auditSyncHealth(state:AuditState,configured:boolean) {
 return {scheduler_enabled:state.enabled,schedule_mode:state.schedule_mode,daily_time:state.daily_time,credential_configured:configured,interval_minutes:state.interval_minutes,tick_seconds:1,page_size:100,next_run_at:state.next_run_at,last_success_at:state.last_success_at,watermark:state.watermark,lag_seconds:state.watermark?Math.max(0,Math.floor((Date.now()-Date.parse(state.watermark))/1000)-120):null,status:!configured?'not_configured':!state.enabled?'disabled':state.status==='failed'?'failed':state.status==='running'?'running':state.window_start?'catching_up':'scheduled'};
}
