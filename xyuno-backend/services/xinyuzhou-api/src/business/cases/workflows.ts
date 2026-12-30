import {operationSortFields} from '@xinyuzhou/contracts/operation-sort';
import {readListSort,sortedPage} from '../list-sort.js';
import { managesWorkflows as manage, maySuspendAccounts as suspend } from './workflow-access.js';
import { randomUUID } from 'node:crypto';
import { caseCommandOperation } from '../../shared/case-archive.js';
import { fields, requireValue, revision, text } from '../rules.js';
import { enumValue, list } from '../product/values.js';
import type { EnrichCases, JsonObject, Scope } from '../ports/case-archive.js';
import { ACTIVE_GAP_MINUTES, ACTIVE_TAIL_MINUTES } from '../ports/workflows.js';
import type { WorkflowConfig, WorkflowSource, WorkOrder, WorkflowStore, WorkflowTransaction, WorkCommand } from '../ports/workflows.js';
import type { ProductQuery } from '../ports/product-query.js';
import { pagination } from '../product/query.js';
import { grantOperationId, mayGrantAccountCredit } from '../product/account-credit-grant.js';
import { digest } from './service.js';

type Principal=Scope & {permissions?:unknown;capabilities?:unknown};
import {selected} from '../product/operation-filters.js';

export interface WorkflowRequest {actor:Principal;query:Pick<ProductQuery, 'limit'|'cursor'> & {domain?:string;queue?:string;source?:string;sort?:string;states?:string;conclusions?:string;tenant_id?:string;activity_date?:string};body:unknown;key:unknown;path:string}
export interface WorkloadRequest {actor:Principal;query:{from?:string;to?:string;tenant?:string;source?:string}}
const dayText=(d:Date)=>d.toISOString().slice(0,10);
const shanghaiToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
const parseDay=(value:string,field:string)=>{
    requireValue(/^\d{4}-\d{2}-\d{2}$/.test(value),'invalid_range',field+'须为 YYYY-MM-DD。');
    const date=new Date(value+'T00:00:00Z');
    requireValue(!Number.isNaN(date.getTime()) && dayText(date)===value,'invalid_range',field+'不是有效日期。');
    return date;
};
const sum=(items:number[])=>items.reduce((a,b)=>a+b,0);
export type ReviewerDirectory=(tenant:string,ids:string[],source?:string)=>Promise<void>;
export interface Dispatch {execute:(order:WorkOrder)=>Promise<unknown>;lookup:(order:WorkOrder)=>Promise<{found:false}|{found:true;result:unknown}>;definite:(error:unknown)=>boolean;message:(error:unknown)=>string}
const actions={creator:['approve'],publication:['publish'],generation:['release'],report:['none','hide','suspend','hide_suspend','reject_review'],support:['resolve'],credit_grant:['grant_credit'],payment_review:['record_conclusion'],notice_grant:['send_notice'],creator_settlement:['apply_settlement']};
const scope=(a:Principal)=>{
    if(a.role==='superadmin') return null;
    requireValue(a.tenant_id && ['dealer','admin'].includes(a.role),'tenant_required','审核人员缺少租户范围。','forbidden');
    return a.tenant_id;
};
const permissions=(a:Principal)=>({actor_id:a.id,actor_tenant_id:scope(a),can_manage:manage(a),can_suspend:suspend(a)});
const audit=(actor:string,event:string,extra:JsonObject={})=>({actor,event,at:new Date().toISOString(),...extra});
function strings(value:unknown,max:number,length:number,field:string):string[]{
    requireValue(Array.isArray(value)&&value.length<=max,'invalid_field',field+'数量无效。');
    const items=value.map(x=>text(x,field,length,true).trim());
    requireValue(new Set(items).size===items.length,'invalid_field',field+'不可重复。');
    return items;
}
function config(value:unknown,source:WorkflowSource):WorkflowConfig {
    fields(value,['name','reviewers','actions','reasons','checks','sla_hours']);
    const rawChecks=value.checks===undefined?[]:value.checks;
    requireValue(Array.isArray(rawChecks)&&rawChecks.length<=30,'invalid_checks','最多可配置 30 个检查项。');
    const checks=rawChecks.map(check=>{
        fields(check,['id','title','description','required']);
        const id=text(check.id,'id',64,true);
        requireValue(/^[a-zA-Z0-9_-]+$/.test(id)&&typeof check.required==='boolean','invalid_check','检查项标识或必填设置无效。');
        return {id,title:text(check.title,'title',80,true).trim(),description:text(check.description??'','description',500).trim(),required:check.required};
    });
    requireValue(new Set(checks.map(c=>c.id)).size===checks.length,'invalid_check','检查项标识不可重复。');
    const choices=strings(value.actions,8,25,'actions');
    requireValue(choices.every(a=>actions[source].includes(a)),'invalid_action','动作与来源不匹配。');
    const sla=value.sla_hours;
    requireValue(sla===undefined||sla===null||(Number.isInteger(sla)&&(sla as number)>=1&&(sla as number)<=720),'invalid_sla','处理时限须为 1 至 720 的整数小时。');
    return {name:text(value.name,'name',100,true).trim(),reviewers:strings(value.reviewers,30,160,'reviewers'),
        actions:choices,reasons:strings(value.reasons,30,200,'reasons'),checks,...(typeof sla==='number'?{sla_hours:sla}:{})};
}
function mayRead(a:Principal,o:WorkOrder){
    requireValue(manage(a)||o.assignee===a.id||o.config?.reviewers.includes(a.id),'not_found','工单不存在或无权查看。','missing');
}
function orderView(o:WorkOrder) {
    const {command:_command,operation:_operation,evidence:_evidence,ai_evidence:_aiEvidence,moderation_review,...visible}=o;
    return moderation_review ? {...visible,moderation_review} : visible;
}
function routedEvidence(order:WorkOrder) {
    return order.ai_evidence?.flatMap(entry=>entry.routing ? [entry.routing] : []) ?? [];
}
function commandFor(order:WorkOrder,a:Principal,b:JsonObject){
    if(order.domain==='notice_grant'){
        // A reward notice goes out only when a person approves it; rejecting it drops the batch without telling anyone.
        const conclusion=enumValue(b.conclusion,['approved','rejected'],'conclusion');
        const action=conclusion==='approved'?'send_notice':'reject';
        const reason=text(b.reason??'','reason',2000,conclusion==='rejected').trim();
        requireValue(b.action===undefined||b.action===action,'invalid_action','动作与审核结论不匹配。');
        requireValue(action==='reject'||order.config!.actions.includes(action),'invalid_action','流程未启用发送通知。');
        const path='/admin/v1/product/notice-batches/'+encodeURIComponent(order.case_id)+'/decision';
        const command:WorkCommand={actor:{id:a.id,role:a.role,tenant_id:a.tenant_id},path,key:'work-order:'+order.id,
            body:{conclusion,reason,work_order_revision:order.revision+1}};
        return {conclusion,action,reason,command,operation:caseCommandOperation(command.actor,command.key,'POST',path,command.body)};
    }
    if(order.domain==='creator_settlement'){
        // A correction of a creator's day is carried out only when a person approves it; rejecting it drops the request without touching any account.
        const conclusion=enumValue(b.conclusion,['approved','rejected'],'conclusion');
        const action=conclusion==='approved'?'apply_settlement':'reject';
        const reason=text(b.reason??'','reason',2000,conclusion==='rejected').trim();
        requireValue(b.action===undefined||b.action===action,'invalid_action','动作与审核结论不匹配。');
        requireValue(action==='reject'||order.config!.actions.includes(action),'invalid_action','流程未启用执行结算。');
        const path='/admin/v1/product/creator-adjustments/'+encodeURIComponent(order.case_id)+'/decision';
        const command:WorkCommand={actor:{id:a.id,role:a.role,tenant_id:a.tenant_id},path,key:'work-order:'+order.id,
            body:{conclusion,reason,work_order_revision:order.revision+1}};
        return {conclusion,action,reason,command,operation:caseCommandOperation(command.actor,command.key,'POST',path,command.body)};
    }
    if(order.domain==='payment_review'){
        // A held payment gets a person's conclusion. It is recorded, never executed: no refund, no clawback, no order change.
        const conclusion=enumValue(b.conclusion,['verified_paid','verified_unpaid','refund_handled','no_action'],'conclusion');
        const reason=text(b.reason??'','reason',2000,true).trim();
        requireValue(b.action===undefined||b.action==='record_conclusion','invalid_action','动作与审核结论不匹配。');
        requireValue(order.config!.actions.includes('record_conclusion'),'invalid_action','流程未启用记录结论。');
        const path='/admin/v1/product/payment-reviews/'+encodeURIComponent(order.case_id)+'/conclusion';
        const command:WorkCommand={actor:{id:a.id,role:a.role,tenant_id:a.tenant_id},path,key:'work-order:'+order.id,
            body:{conclusion,reason,work_order_revision:order.revision+1}};
        return {conclusion,action:'record_conclusion',reason,command,operation:caseCommandOperation(command.actor,command.key,'POST',path,command.body)};
    }
    const report=order.domain==='report';
    const conclusion=enumValue(b.conclusion,report?['upheld','dismissed']:['approved','rejected'],'conclusion');
    const reason=text(b.reason??'','reason',2000,report||order.source==='support'||conclusion==='rejected').trim();
    if(order.domain==='credit_grant'){
        const action=conclusion==='approved'?'grant_credit':'reject';
        requireValue(b.action===undefined||b.action===action,'invalid_action','动作与审核结论不匹配。');
        requireValue(action==='reject'||order.config!.actions.includes(action),'invalid_action','流程未启用发放积分。');
        const path='/admin/v1/product/accounts/'+encodeURIComponent(order.account_id)+'/credit-grants';
        const command:WorkCommand={actor:{id:a.id,role:a.role,tenant_id:a.tenant_id},path,key:order.id,
            body:{...order.evidence,work_order_revision:order.revision+1}};
        return {conclusion,action,reason,command,operation:caseCommandOperation(command.actor,command.key,'POST',path,command.body)};
    }
    let action:string,body:JsonObject;
    if(report) {
        action=conclusion==='upheld'?enumValue(b.action,order.config!.actions,'action'):'none';
        requireValue(conclusion==='upheld'||b.action==null||b.action==='none','invalid_action','举报不成立不能执行处罚。');
        const target=order.evidence.target_type;
        if(action==='hide'||action==='hide_suspend') requireValue(['publication','post','comment'].includes(String(target)),
            'invalid_target','该类举报目标不支持下架。');
        if(action==='reject_review') requireValue(target==='publication' && order.evidence.target_review_id,
            'invalid_target','只有关联待审核作品才能执行驳回。');
        if(action.includes('suspend')) requireValue(suspend(a),'permission_denied','无权停用帐号。','forbidden');
        body={resolution:reason,action,conclusion};
    } else {
        action=conclusion==='rejected'?'reject':order.source==='generation'?'release':order.source==='creator'?'approve':order.source==='support'?'resolve':'publish';
        requireValue(conclusion==='rejected'||order.config!.actions.includes(action),'invalid_action','流程未启用该动作。');
        if(action==='release') requireValue(typeof order.evidence.generated_text==='string' && order.evidence.generated_text.trim() ||
            Array.isArray(order.evidence.generated_images) && order.evidence.generated_images.length ||
            Array.isArray(order.evidence.generated_audio) && order.evidence.generated_audio.length,'missing_output','该轮没有可发放的生成结果。');
        body={status:conclusion,reason};
        if(order.source==='publication') body.age_rating=enumValue(b.age_rating??'unrated',['unrated','general','adult'],'age_rating');
        if(action==='release') body.action='release';
    }
    const path='/admin/v1/product/'+(report?'reports/':order.domain==='creator'?'creators/':order.domain==='support'?'tickets/':'reviews/')+encodeURIComponent(order.case_id)+(report?'/resolve':'/decision');
    const command:WorkCommand={actor:{id:a.id,role:a.role,tenant_id:a.tenant_id},path,key:'work-order:'+order.id,body};
    return {conclusion,action,reason,command,operation:caseCommandOperation(command.actor,command.key,'POST',path,body)};
}
export class WorkflowService {
    constructor(private readonly store:WorkflowStore,private readonly enrich:EnrichCases){}
    /** Read-only review outcome for Client; Client still receives decisions through the order's command. */
    async caseResult(domain:string,caseId:string,attemptId?:string,tenantId?:string){
        requireValue(['review','creator','report','support','credit_grant','payment_review','notice_grant','creator_settlement'].includes(domain),'invalid_domain','案卷类型无效。');
        const id=text(caseId,'case_id',512,true),attempt=attemptId===undefined?null:text(attemptId,'attempt_id',512,true);
        const tenant=tenantId===undefined?null:text(tenantId,'tenant_id',160,true);
        const row=await this.store.caseResult(domain,id,attempt,tenant);
        requireValue(row,'case_not_found','案卷不存在。','missing');
        const decided=row.order_id!==null && row.conclusion!==null;
        return {domain:row.domain,case_id:row.case_id,attempt_id:row.attempt_id,case_status:row.case_status,submitted_at:row.submitted_at,
            work_order:row.order_id===null?null:{id:row.order_id,state:row.state,conclusion:row.conclusion,action:row.action,
                reason:row.reason,decided_at:row.decided_at},
            // Confirmed means the decision was applied to Client; unknown or failed rounds must not be shown as final.
            result_confirmed:decided && row.state==='completed'};
    }
    async generationCaseResults(tenantId:unknown,ids:unknown) {
        const tenant=text(tenantId,'tenant_id',160,true);
        requireValue(Array.isArray(ids) && ids.length>0 && ids.length<=100 &&
            ids.every(id=>typeof id==='string' && /^gen_[a-f0-9]{64}$/.test(id)), 'invalid_field','审核 ID 列表无效。');
        const requested=[...new Set<string>(ids)];
        const rows=await this.store.generationCaseResults(tenant,requested);
        const byId=new Map(rows.map(row=>[row.case_id,row]));
        return {tenant_id:tenant,items:requested.map(id=>{
            const row=byId.get(id);
            if(!row) return {id,result:null};
            return {id,result:{
                domain:'review',case_id:row.case_id,attempt_id:row.case_id,
                result_confirmed:row.order_id!==null && row.conclusion!==null && row.state==='completed',
                work_order:row.order_id===null?null:{state:row.state,conclusion:row.conclusion},
            }};
        })};
    }
    private creditReceipt(o:WorkOrder){
        return {account_id:o.account_id,operation_id:o.evidence.operation_id as string,work_order_id:o.id,
            work_order_state:o.state,amount_microcredits:o.evidence.amount_microcredits as number,reason:o.evidence.reason as string};
    }
    async lookupCreditRequest(r:WorkflowRequest,accountId:string,key:string){
        requireValue(mayGrantAccountCredit(r.actor),'permission_denied','无权申请发放积分。','forbidden');
        const operationId=grantOperationId(key);
        const order=await this.store.transaction(tx=>tx.creditRequest(r.actor.id,operationId,accountId,scope(r.actor)));
        return order?{found:true as const,result:this.creditReceipt(order)}:{found:false as const};
    }
    async requestCredit(r:WorkflowRequest,target:{id:string;tenant_id:string;display:string;upstream_user_id:string},credit:{amount_microcredits:number;reason:string}){
        requireValue(mayGrantAccountCredit(r.actor),'permission_denied','无权申请发放积分。','forbidden');
        const operationId=grantOperationId(r.key),tenant=scope(r.actor);
        requireValue(tenant===null||target.tenant_id===tenant,'permission_denied','无法为其他租户申请积分。','forbidden');
        const evidence={account_id:target.id,tenant_id:target.tenant_id,account_name:target.display,upstream_user_id:target.upstream_user_id,
            ...credit,applicant_id:r.actor.id,operation_id:operationId};
        const fingerprint=digest(['credit_grant',target.id,target.tenant_id,target.upstream_user_id,credit]);
        return this.store.transaction(async tx=>{
            const prior=await tx.prior(r.actor.id,operationId,fingerprint);
            const id=prior??await tx.createCreditRequest(randomUUID(),evidence);
            if(!prior) await tx.receipt(r.actor.id,operationId,fingerprint,id);
            const order=await tx.order(id,tenant);
            requireValue(order,'not_found','积分申请不存在。','missing');
            return this.creditReceipt(order);
        });
    }
    async flows(r:WorkflowRequest) {
        const {limit,cursor}=pagination(r.query);
        const access=permissions(r.actor);
        const createTenant=access.actor_tenant_id ?? (access.can_manage ? await this.store.transaction(tx=>tx.configuredTenant()) : null);
        return {...list(await this.store.flows(access.actor_tenant_id,cursor,limit+1),limit),...access,create_tenant_id:createTenant};
    }
    async orders(r:WorkflowRequest) {
        const cursor=r.query.cursor || '';
        const order=readListSort('work-orders',r.query.sort,cursor,operationSortFields['work-orders']);
        const {limit}=pagination(order ? {limit:r.query.limit} : r.query);
        const domain=enumValue(r.query.domain||'',['','review','creator','report','support','credit_grant','payment_review','notice_grant','creator_settlement'],'domain');
        const queue=enumValue(r.query.queue||'',['','team','available','mine','exception','completed','unassigned','handled','reviewed','focused','priority','await_detection','due_soon','overdue'],'queue');
        const activityDate=r.query.activity_date||'';
        if(activityDate) parseDay(activityDate,'activity_date');
        const source=enumValue(r.query.source||'',['','publication','generation','creator','report','support','credit_grant','payment_review','notice_grant','creator_settlement'],'source');
        const states = selected(r.query.states ?? 'all',['unconfigured','available','assigned','executing','unknown','failed','completed','superseded','insufficient'],'states');
        const conclusions = selected(r.query.conclusions ?? 'all',['undecided','approved','rejected','upheld','dismissed'],'conclusions');
        const tenant=scope(r.actor), requestedTenant=text(r.query.tenant_id || '', 'tenant_id', 160);
        requireValue(!tenant || !requestedTenant || tenant===requestedTenant, 'permission_denied', '只能查看本租户工单。', 'forbidden');
        const rows=await this.store.orders(tenant || requestedTenant || null,manage(r.actor)?null:r.actor.id,domain,source,queue,r.actor.id,cursor,limit+1,order,states,conclusions,activityDate);
        const page=sortedPage(rows,limit,order);
        return {...page,items:page.items.map(orderView),...permissions(r.actor)};
    }
    /** The actor's work-order notices, newest first, with read marks kept on the server. */
    async notices(a:Principal,query:{cursor?:string;limit?:string;unread?:string;event?:string;q?:string}) {
        const limit=query.limit===undefined?20:Number(query.limit);
        requireValue(Number.isInteger(limit)&&limit>=1&&limit<=100,'invalid_pagination','每页条数须为 1 至 100。');
        requireValue(query.unread===undefined||['0','1'].includes(query.unread),'invalid_filter','未读筛选无效。');
        let after=null;
        if(query.cursor) {
            let parts:unknown;
            try { parts=JSON.parse(Buffer.from(text(query.cursor,'cursor',1000),'base64url').toString()); } catch { parts=null; }
            requireValue(Array.isArray(parts)&&parts.length===3&&parts.every(part=>typeof part==='string')&&Number.isFinite(Date.parse(parts[0]))&&/^\d{1,18}$/.test(parts[2]),
                'invalid_pagination','分页标识无效。');
            after={at:parts[0],order_id:parts[1],seq:parts[2]};
        }
        const event=enumValue(query.event||'',['','assigned','transferred_in','transferred_out','failed','unknown'],'event');
        const q=text((query.q||'').trim(),'q',200);
        const rows=await this.store.notices(scope(a),manage(a)?null:a.id,a.id,after,limit+1,{unread:query.unread==='1',event,q});
        const page=rows.slice(0,limit),last=page.at(-1);
        return {items:page.map(({seq:_seq,...notice})=>notice),
            next_cursor:rows.length>limit&&last?Buffer.from(JSON.stringify([last.at,last.order_id,last.seq])).toString('base64url'):null};
    }
    /** Read marks are kept for 180 days. */
    purgeNoticeReads() { return this.store.purgeNoticeReads(180); }
    /** Marks listed notices, or every visible notice up to a time, as read for the actor. Repeating a mark changes nothing. */
    async markNoticesRead(a:Principal,body:unknown) {
        fields(body,['items','before']);
        requireValue((body.items===undefined)!==(body.before===undefined),'invalid_request','须提供 items 或 before 之一。');
        const time=(value:unknown,name:string)=>{ requireValue(typeof value==='string'&&value.length<=40&&Number.isFinite(Date.parse(value)),'invalid_field',name+' 须为有效时间。'); return value; };
        let mark:{items:{order_id:string;event:string;at:string}[]}|{before:string};
        if(body.items!==undefined) {
            requireValue(Array.isArray(body.items)&&body.items.length>=1&&body.items.length<=100,'invalid_field','items 须为 1 至 100 条。');
            mark={items:body.items.map(item=>{
                fields(item,['order_id','event','at']);
                return {order_id:text(item.order_id,'order_id',160,true),event:enumValue(item.event,['assigned','transferred_in','transferred_out','failed','unknown'] as const,'event'),at:time(item.at,'at')};
            })};
        } else mark={before:time(body.before,'before')};
        return {marked:await this.store.markNoticesRead(scope(a),manage(a)?null:a.id,a.id,mark)};
    }
    /** Queue totals for the list's current filters; validation mirrors orders() without sort, paging or queue. */
    async counts(r:WorkflowRequest) {
        const domain=enumValue(r.query.domain||'',['','review','creator','report','support','credit_grant','payment_review','notice_grant','creator_settlement'],'domain');
        const activityDate=r.query.activity_date||'';
        if(activityDate) parseDay(activityDate,'activity_date');
        const source=enumValue(r.query.source||'',['','publication','generation','creator','report','support','credit_grant','payment_review','notice_grant','creator_settlement'],'source');
        const states = selected(r.query.states ?? 'all',['unconfigured','available','assigned','executing','unknown','failed','completed','superseded','insufficient'],'states');
        const conclusions = selected(r.query.conclusions ?? 'all',['undecided','approved','rejected','upheld','dismissed'],'conclusions');
        const tenant=scope(r.actor), requestedTenant=text(r.query.tenant_id || '', 'tenant_id', 160);
        requireValue(!tenant || !requestedTenant || tenant===requestedTenant, 'permission_denied', '只能查看本租户工单。', 'forbidden');
        const {unassigned,...counts}=await this.store.counts(tenant || requestedTenant || null,manage(r.actor)?null:r.actor.id,r.actor.id,domain,source,states,conclusions,activityDate);
        return {counts:{...counts,...(manage(r.actor)?{unassigned}:{})},as_of:new Date().toISOString(),...permissions(r.actor)};
    }
    async supportTickets(a:Principal,rows:JsonObject[]):Promise<JsonObject[]> {
        if(!rows.length) return [];
        const tenant=scope(a),manager=manage(a);
        const links=await this.store.supportLinks(rows.map(row=>String(row.id)),tenant,manager?null:a.id);
        const byTicket=new Map(links.map(link=>[link.case_id,link]));
        const currentLink=(row:JsonObject)=>{
            const link=byTicket.get(String(row.id));
            return link && link.tenant_id===row.tenant_id && (!row.review_attempt_id || link.attempt_id===row.review_attempt_id)
                ? link : undefined;
        };
        const missing=rows.filter(row=>!currentLink(row) && row.status!=='closed');
        const candidates=new Set(!manager && missing.length
            ? await this.store.supportCandidateTenants([...new Set(missing.map(row=>String(row.tenant_id)))],a.id) : []);
        return rows.map(row=>{
            const link=currentLink(row);
            if(link) {
                const {case_id:_id,tenant_id:_tenant,attempt_id:_attempt,...fields}=link;
                return {...row,...fields,can_create_work_order:false};
            }
            return {...row,approved_at:null,can_create_work_order:row.status!=='closed' && (manager || candidates.has(String(row.tenant_id)))};
        });
    }
    async ensureSupport(r:WorkflowRequest,ticket:JsonObject,deliver:()=>Promise<{attempt_id:string}>) {
        const a=r.actor;
        const [current]=await this.supportTickets(a,[ticket]);
        if(!current.work_order_id) {
            requireValue(ticket.status!=='closed','ticket_closed','工单已关闭。','conflict');
            requireValue(current.can_create_work_order,'permission_denied','无权处理此客服审核。','forbidden');
        }
        // Bind the key to the round before dispatch. A replay after the customer reopens
        // the ticket must not create or return a review for the new request.
        const attempt=String(ticket.review_attempt_id || ticket.id);
        const original=await this.write(r,async()=>attempt);
        if(original!==attempt) {
            const [previous]=await this.store.supportLinks([String(ticket.id)],scope(a),manage(a)?null:a.id,original);
            requireValue(previous && previous.tenant_id===ticket.tenant_id,'case_superseded','原客服审核轮次已失效。','conflict');
            return {work_order_id:previous.work_order_id,work_order_state:previous.work_order_state,
                work_order_conclusion:previous.work_order_conclusion,work_order_reason:previous.work_order_reason,approved_at:previous.approved_at,
                can_open_work_order:previous.can_open_work_order,can_create_work_order:false};
        }
        if(current.work_order_id) return current;
        const receipt=await deliver();
        requireValue(receipt.attempt_id===original,'case_superseded','客服工单已进入新一轮，请刷新。','conflict');
        const [result]=await this.supportTickets(a,[{...ticket,review_attempt_id:receipt.attempt_id}]);
        requireValue(result.work_order_id,'support_review_pending','审核工单等待归档确认，请使用原请求重试。','unavailable');
        return result;
    }
    async summary(a:Principal) {
        const rows=await this.store.summary(scope(a),manage(a)?null:a.id,a.id);
        const empty=()=>({publication:0,generation:0,creator:0,report:0,support:0,credit_grant:0,payment_review:0,notice_grant:0,creator_settlement:0});
        const team=empty(),mine=empty();
        let available=0,unassigned=0,exception=0;
        for(const row of rows){
            team[row.source]=row.team;mine[row.source]=row.mine;
            available+=row.available;unassigned+=row.unassigned;exception+=row.exception;
        }
        return {team,mine,available,...(manage(a)?{unassigned}:{}),exception,...permissions(a)};
    }
    private workloadScope(r:WorkloadRequest) {
        requireValue(manage(r.actor),'permission_denied','没有流程管理权限。','forbidden');
        const own=scope(r.actor);
        if(r.query.tenant) requireValue(own===null||own===r.query.tenant,'permission_denied','无法查看其他租户。','forbidden');
        const today=shanghaiToday(),to=r.query.to||today;
        const from=r.query.from||dayText(new Date(parseDay(to,'to').getTime()-6*86400000));
        const span=(parseDay(to,'to').getTime()-parseDay(from,'from').getTime())/86400000;
        requireValue(span>=0 && span<=30,'invalid_range','日期范围须为 1 至 31 天。');
        requireValue(to<=today,'invalid_range','结束日期不能晚于今天。');
        const source=enumValue(r.query.source||'',['','publication','generation','creator','report','support','credit_grant','payment_review','notice_grant','creator_settlement'],'source');
        return {tenant:own??(r.query.tenant||null),window:{from,to},source};
    }
    async workload(r:WorkloadRequest) {
        const {tenant,window,source}=this.workloadScope(r);
        const snapshot=await this.store.workload(tenant,window,source);
        const people=snapshot.people.map(p=>({...p,
            handled:sum(p.daily.map(d=>d.handled)),decided:sum(p.daily.map(d=>d.decided)),active_seconds:sum(p.daily.map(d=>d.active_seconds))}));
        const days=people[0]?.daily.map((_,i)=>({day:people[0].daily[i].day,
            handled:sum(people.map(p=>p.daily[i].handled)),active_seconds:sum(people.map(p=>p.daily[i].active_seconds))}))??[];
        const totals={handled:sum(people.map(p=>p.handled)),decided:sum(people.map(p=>p.decided)),holding:sum(people.map(p=>p.holding)),
            exception:sum(people.map(p=>p.exception)),duration_median_seconds:snapshot.duration_median_seconds,
            active_seconds:sum(people.map(p=>p.active_seconds)),
            oldest_holding_since:people.map(p=>p.oldest_holding_since).filter(Boolean).sort()[0]??null};
        return {range:{...window,time_zone:'Asia/Shanghai'},active_gap_minutes:ACTIVE_GAP_MINUTES,active_tail_minutes:ACTIVE_TAIL_MINUTES,totals,days,people};
    }
    async workloadDetail(r:WorkloadRequest,admin:string) {
        const {tenant,window,source}=this.workloadScope(r);
        const {people}=await this.store.workload(tenant,window,source);
        const person=people.find(p=>p.admin_id===admin);
        requireValue(person,'not_found','人员不在可见范围内。','missing');
        return {range:{...window,time_zone:'Asia/Shanghai'},person,...await this.store.workloadDetail(tenant,window,source,admin)};
    }
    async workbench(a:Principal) {
        return this.store.workbench(scope(a),manage(a)?null:a.id,a.id);
    }
    /** 个人趋势按北京时间日期取 1 至 31 天，截至昨日；与工作台快照同一计数口径。 */
    async workbenchTrend(a:Principal,query:{from?:string;to?:string}) {
        requireValue(query.from&&query.to,'invalid_range','须提供 from 与 to。');
        const span=(parseDay(query.to,'to').getTime()-parseDay(query.from,'from').getTime())/86400000;
        requireValue(span>=0 && span<=30,'invalid_range','日期范围须为 1 至 31 天。');
        requireValue(query.to<shanghaiToday(),'invalid_range','结束日期不能晚于昨天。');
        const window={from:query.from,to:query.to};
        return {range:{...window,time_zone:'Asia/Shanghai'},trend:await this.store.workbenchTrend(scope(a),manage(a)?null:a.id,a.id,window)};
    }
    private async load(id:string,a:Principal,applicantRead=false) {
        const o=await this.store.order(id,scope(a));
        requireValue(o,'not_found','工单不存在。','missing');
        if(!(applicantRead && o.domain==='credit_grant' && o.evidence.applicant_id===a.id)) mayRead(a,o);
        return o;
    }
    async detail(id:string,a:Principal) {
        const o=await this.load(id,a,true);
        const evidence={...o.evidence};
        if(Array.isArray(evidence.assets)) evidence.assets=evidence.assets.map(({id,width,height,bytes})=>({id,width,height,bytes}));
        // Sign only the material the Client still authorizes for the current operator.
        const needsImages=(Array.isArray(evidence.assets)&&evidence.assets.length)||(Array.isArray(evidence.input_images)&&evidence.input_images.length)||
            (Array.isArray(evidence.generated_images)&&evidence.generated_images.length)||
            (Array.isArray(evidence.generated_audio)&&evidence.generated_audio.length);
        const live=o.domain==='review' && needsImages?(await this.enrich(a,o.domain,[o.case_id]))[0]:undefined;
        return {...orderView(o),evidence,...(o.ai_evidence&&{ai_evidence:o.ai_evidence}),
            ...((o.source==='publication'||o.source==='generation') && {frozen_digest:digest(o.evidence)}),
            review_assets:live?.review_assets??{},...permissions(a)};
    }
    private async write(r:WorkflowRequest,fn:(tx:WorkflowTransaction)=>Promise<string>) {
        requireValue(typeof r.key==='string'&&/^[a-zA-Z0-9_.:-]{8,160}$/.test(r.key),'idempotency_key_required','写操作需要 Idempotency-Key。');
        const key=r.key,owner=r.actor.id,fp=digest([r.path,r.body,scope(r.actor),r.actor.role]);
        return this.store.transaction(async tx=>{
            const prior=await tx.prior(owner,key,fp);
            if(prior) return prior;
            const id=await fn(tx);await tx.receipt(owner,key,fp,id);return id;
        });
    }
    async changeFlow(r:WorkflowRequest,id:string|undefined,operation:string,directory:ReviewerDirectory) {
        requireValue(manage(r.actor),'permission_denied','没有流程管理权限。','forbidden');
        const b=r.body,tenant=scope(r.actor);
        // Directory validation takes place outside the write transaction, against the exact draft revision.
        if(operation==='publish'&&id) {
            fields(b,['revision']);
            const f=await this.store.transaction(tx=>tx.flow(id,tenant));
            requireValue(f,'not_found','流程不存在。','missing');
            if(f.revision===b.revision) {
                requireValue(f.draft.reviewers.length && f.draft.actions.length,'incomplete_workflow','请选择审核人员和分支动作。');
                if(f.draft.actions.some(a=>a.includes('suspend'))) requireValue(suspend(r.actor),'permission_denied','无权配置停用帐号。','forbidden');
                await directory(f.tenant_id,f.draft.reviewers,f.source);
            }
        }
        const saved=await this.write(r,async tx=>{
            if(!id){
                fields(b,['tenant_id','domain','source','config']);
                const target=b.tenant_id===undefined ? tenant ?? await tx.configuredTenant() : text(b.tenant_id,'tenant_id',160,true).trim();
                requireValue(target,'workflow_scope_required','无法确定新流程的归属。请使用有明确归属的管理账号创建流程。');
                const domain=enumValue(b.domain,['review','creator','report','support','credit_grant','payment_review','notice_grant','creator_settlement'] as const,'domain');
                requireValue(tenant===null||tenant===target,'permission_denied','无法为其他租户配置流程。','forbidden');
                const source=enumValue(b.source,domain==='report'?['report'] as const:domain==='creator'?['creator'] as const:domain==='support'?['support'] as const:domain==='credit_grant'?['credit_grant'] as const:domain==='payment_review'?['payment_review'] as const:domain==='notice_grant'?['notice_grant'] as const:domain==='creator_settlement'?['creator_settlement'] as const:['publication','generation'] as const,'source');
                const next=randomUUID();
                requireValue(await tx.create(next,target,domain,source,config(b.config,source)),'workflow_exists','该租户与来源已有流程。','conflict');
                return next;
            }
            const f=await tx.flow(id,tenant);
            requireValue(f,'not_found','流程不存在。','missing');
            fields(b,operation==='draft'?['revision','config']:['revision']);revision(b,f.revision);
            if(operation==='draft') await tx.draft(id,config(b.config,f.source));
            else if(operation==='publish') await tx.publish(f,r.actor.id);
            else {
                requireValue(operation==='disable'&&f.enabled,'workflow_inactive','当前流程未启用。','conflict');
                await tx.disable(f);
            }
            return id;
        });
        return this.store.transaction(tx=>tx.flow(saved,tenant));
    }
    /** v0 recovery verifies an existing write receipt without issuing a command. */
    async lookupOrderReceipt(r:WorkflowRequest,id:string,dispatch:Dispatch) {
        const b=r.body,a=r.actor,tenant=scope(a);
        fields(b,['lookup_only','source','operation','original_body']);
        requireValue(b.lookup_only===true,'invalid_lookup','须指定只读回执查询。');
        const source=enumValue(b.source,['creator','report','publication'],'source');
        const operation=enumValue(b.operation,['decide','reconcile','claim','check','assign'],'operation');
        fields(b.original_body,operation==='claim'||operation==='reconcile'?['revision']:operation==='assign'?['revision','assignee','reason']:operation==='check'?
            ['revision','check_id','outcome','reason']:['revision','conclusion','action','reason','age_rating']);
        requireValue(typeof r.key==='string'&&/^[a-zA-Z0-9_.:-]{8,160}$/.test(r.key),'idempotency_key_required','回执查询需要原 Idempotency-Key。');
        const path='/admin/v1/product/work-orders/'+id+'/'+operation;
        const fp=digest([path,b.original_body,tenant,a.role]);
        const o=await this.store.transaction(async tx=>{
            const prior=await tx.prior(a.id,r.key as string,fp);
            requireValue(prior===id,'lookup_not_found','未找到当前身份与原请求匹配的工单回执。','conflict');
            const order=await tx.order(id,tenant);
            requireValue(order,'not_found','工单不存在。','missing');mayRead(a,order);
            requireValue(order.source===source,'invalid_source','查询来源与原工单不匹配。','conflict');
            return order;
        });
        const unconfirmed=(operation==='decide'||operation==='reconcile')&&o.state==='completed'&&(!o.result||typeof o.result==='object'&&'archive_receipt' in o.result);
        if((operation==='decide'||operation==='reconcile')&&(['unknown','executing'].includes(o.state)||unconfirmed)&&o.command){
            requireValue(o.command.actor.id===a.id&&o.command.actor.role===a.role&&
                (o.command.actor.tenant_id??null)===(a.tenant_id??null),'original_actor_required','须由原审核身份核实该决定。','forbidden');
            const receipt=await dispatch.lookup(o);
            requireValue(!unconfirmed||receipt.found,'lookup_unconfirmed','旧权威尚未确认本工单原决定的回执。','conflict');
            if(receipt.found) await this.store.finish(id,'completed',null,receipt.result);
        }
        requireValue(!unconfirmed||o.command,'lookup_unconfirmed','工单缺少可核实的原决定。','conflict');
        return {...await this.detail(id,a),lookup_matched:true as const};
    }
    async changeOrder(r:WorkflowRequest,id:string,operation:string,dispatch:Dispatch,directory:ReviewerDirectory) {
        const b=r.body,a=r.actor,tenant=scope(a);
        if(operation==='assign'){
            requireValue(manage(a),'permission_denied','没有转派权限。','forbidden');
            fields(b,['revision','assignee','reason']);
            const current=await this.load(id,a);
            if(current.revision===b.revision) await directory(current.tenant_id,[text(b.assignee,'assignee',160,true)],current.source);
        }
        await this.write(r,async tx=>{
            const o=await tx.order(id,tenant);
            requireValue(o,'not_found','工单不存在。','missing');mayRead(a,o);
            if(operation==='reconcile'){
                fields(b,['revision']);revision(b,o.revision);
                requireValue(manage(a) || o.assignee===a.id && o.command?.actor.id===a.id,'permission_denied','没有核实该决定的权限。','forbidden');
                requireValue(['failed','executing','unknown'].includes(o.state),'invalid_state','当前没有待核实的动作。','conflict');
                return id;
            }
            if(operation==='claim'||operation==='assign'){
                fields(b,operation==='claim'?['revision']:['revision','assignee','reason']);revision(b,o.revision);
                const claiming=operation==='claim',assignee=claiming?a.id:text(b.assignee,'assignee',160,true);
                requireValue(o.state==='available'||(!claiming&&o.state==='assigned'),'order_unavailable','工单当前不可领取或转派。','conflict');
                requireValue(!claiming||o.config?.reviewers.includes(a.id),'permission_denied','您不在该工单的候选人中。','forbidden');
                await tx.assign(id,assignee,audit(a.id,operation,{assignee,previous:o.assignee,reason:claiming?null:text(b.reason,'reason',2000,true)}));
                return id;
            }
            fields(b,operation==='check'?['revision','check_id','outcome','reason']:['revision','conclusion','action','reason','age_rating']);
            revision(b,o.revision);
            requireValue(o.state==='assigned'&&o.assignee===a.id,'permission_denied','仅当前审核人可处理待审工单。','forbidden');
            requireValue(o.status===(o.domain==='report'?'open':'pending'),'case_superseded','该轮已失效。','conflict');
            const checks=o.config?.checks??[];
            const results=new Map(o.history.filter(e=>e.event==='check'||e.event==='check_issue'||e.event==='check_resolved').map(e=>[e.check_id,e]));
            if(operation==='check'){
                const item=checks.find(check=>check.id===b.check_id);
                requireValue(item,'invalid_check','此工单没有该检查项。');
                const outcome=enumValue(b.outcome===undefined?'passed':b.outcome,['passed','issue'],'outcome');
                const previous=results.get(item.id);
                const entry={check_id:item.id,title:item.title};
                if(outcome==='issue'){
                    const reason=text(b.reason,'reason',500,true).trim();
                    if(previous?.event!=='check_issue'||previous.reason!==reason)
                        await tx.confirmCheck(id,audit(a.id,'check_issue',{...entry,reason}));
                } else {
                    requireValue(b.reason===undefined,'invalid_field','确认通过时无需问题说明。');
                    if(!previous||previous.event==='check_issue')
                        await tx.confirmCheck(id,audit(a.id,previous?'check_resolved':'check',entry));
                }
                return id;
            }
            const d=commandFor(o,a,b);
            if(d.action==='publish'||d.action==='release'){
                const routes=routedEvidence(o).filter(route=>route.mode!=='observe');
                requireValue(!o.moderation_pending && (!routes.length||routes.some(route=>route.coverage==='complete')),
                    'case_detection_pending','该审核轮次仍需补充检测。','conflict');
            }
            if(d.conclusion==='approved'||d.conclusion==='upheld'){
                const issue=checks.find(check=>results.get(check.id)?.event==='check_issue');
                requireValue(!issue,'checks_have_issues','请先处理检查项中的问题：'+issue?.title+'。');
                const missing=checks.find(check=>check.required&&!results.has(check.id));
                requireValue(!missing,'checks_incomplete','请先确认必填检查项：'+missing?.title+'。');
            }
            if(o.source==='credit_grant' && d.conclusion==='rejected'){
                await tx.rejectCredit(id,d.reason,audit(a.id,'decide',{conclusion:d.conclusion,action:d.action,reason:d.reason}));
                return id;
            }
            await tx.decide(id,d.conclusion,d.action,d.reason,d.command,d.operation,audit(a.id,'decide',{conclusion:d.conclusion,action:d.action,reason:d.reason}));
            return id;
        });
        if(operation==='decide'||operation==='reconcile'){
            const o=await this.load(id,a);
            if(['executing','unknown','failed'].includes(o.state) && o.command) {
                if(o.command.actor.id!==a.id && operation==='reconcile' && manage(a)){
                    // A manager can verify the original receipt, but cannot reissue another operator's command.
                    const replay=await dispatch.lookup(o);
                    if(replay.found) await this.store.finish(id,'completed',null,replay.result);
                    return this.detail(id,a);
                }
                requireValue(o.command.actor.id===a.id&&o.command.actor.role===a.role&&o.command.actor.tenant_id===a.tenant_id,'permission_denied','审核身份已变更。','forbidden');
                if(o.action?.includes('suspend')) requireValue(suspend(a),'permission_denied','无权执行帐号停用。','forbidden');
                if(o.domain==='credit_grant'){
                    // A replay can arrive after Client committed but before Business recorded the response.
                    let receipt;
                    try { receipt=await dispatch.lookup(o); }
                    catch(error) {
                        await this.store.finish(id,'unknown',dispatch.message(error),null);
                        return this.detail(id,a);
                    }
                    if(receipt.found){
                        await this.store.finish(id,'completed',null,receipt.result);
                        return this.detail(id,a);
                    }
                }
                try { const result=await dispatch.execute(o);await this.store.finish(id,'completed',null,result); }
                catch(error) {
                    const state=dispatch.definite(error)?'failed':'unknown';
                    await this.store.finish(id,state,dispatch.message(error),null);
                }
            }
        }
        return this.detail(id,a);
    }
}
