import {operationFilters} from '../product/operation-filters.js';
import {operationSortFields} from '@xinyuzhou/contracts/operation-sort';
import {readListSort,sortCursor} from '../list-sort.js';
import { measureContent, PageContentSizes, MeasuredSizePage, needsAssetMeasurement } from '../product/content-size.js';
import type { Snapshot } from '../ports/works.js';
import { managesWorkflows } from './workflow-access.js';
import { createHash } from 'node:crypto';
import { caseCommandOperation,caseEvidenceDigest,type CaseArchiveEvent } from '../../shared/case-archive.js';
import { caseModeration } from './moderation.js';
import { frozenScene } from './frozen-moderation.js';
import type { FrozenPolicyReader } from '../ports/frozen-moderation.js';
import { validateCaseDecision } from '../product/case-decision-input.js';
import { pagination } from '../product/values.js';
import { requireValue, text } from '../rules.js';
import type { CaseDomain, CaseStore, Scope, ArchivedCase, JsonObject, CaseCommand, EnrichCases, LiveCaseFields, CaseSearch, SearchCaseAccounts } from '../ports/case-archive.js';

export const digest = caseEvidenceDigest;
export interface CaseRequest {
    workflowOrderId?:string;
    actor: Scope;
    method: string;
    path: string;
    body: unknown;
    requestId: unknown;
    query: Readonly<Record<string,string|null>>;
}
interface CommandPeer {
    lookup(): Promise<{found:false}|{found:true;result:unknown}>;
    execute(attempt: string): Promise<unknown>;
    definite(error: unknown): boolean;
    keyConflict?(error: unknown): boolean;
}

const fields: Record<CaseDomain,string[]> = {
    support:['id','account_id','subject','messages','ticket_status'],
    review:['id','account_id','work_id','publication_id','source_revision','snapshot','requested_visibility','status','reason','reviewed_by','created_at','decided_at'],
    creator:['id','account_id','statement','status','reason','reviewed_by','created_at','updated_at'],
    report:['id','account_id','target_type','target_id','target_account_id','reason','status','resolution','reviewed_by','created_at'],
    participation:['id','activity_id','account_id','primary_claimed','secondary_claimed','created_at','review_status','evidence','review_reason','reviewed_by'],
    withdrawal:['id','account_id','amount','status','mode','reason','reviewed_by','created_at'],
    creator_settlement:['id','tenant_id','account_id','kind','day','author_id','publication_id','evidence','status','conclusion','reason','reviewed_by','result','created_at','decided_at'],
    notice_grant:['id','tenant_id','account_id','title','text','reward','evidence','status','conclusion','reason','reviewed_by','sent_count','created_at','decided_at'],
    payment_review:['id','account_id','order_id','peer_order_id','kind','channel','evidence','status','conclusion','reason','reviewed_by','created_at','decided_at'],
};
const immutable: Record<CaseDomain,string[]> = {
    support:['subject','messages'],
    review:['snapshot','source_revision','work_id','publication_id','requested_visibility'],
    creator:['statement'],report:['reason','target_type','target_id','target_account_id'],
    participation:['evidence','activity_id'],withdrawal:['amount','mode'],
    payment_review:['evidence','order_id','peer_order_id','kind','channel'],
    notice_grant:['title','text','reward','evidence','tenant_id'],
    creator_settlement:['kind','day','author_id','publication_id','evidence','tenant_id'],
};

function project(item:ArchivedCase, live:LiveCaseFields, list:boolean, page?:PageContentSizes) {
    const merged={...item.evidence,...item.outcome};
    for(const key of immutable[item.domain]) if(key in item.evidence) merged[key]=item.evidence[key];
    const value:JsonObject={};
    for(const field of fields[item.domain]) {
        let v=merged[field];
        if(typeof v==='string' && ['created_at','updated_at','decided_at'].includes(field)) v=new Date(v).toISOString();
        value[field]=v;
    }
    if(item.work_order_id) value.work_order_id=item.work_order_id;
    if(['review','creator','report','support'].includes(item.domain)) value.approved_at=item.approved_at ?? null;
    value.id=item.case_id;
    value.tenant_id=item.tenant_id;
    if(list) value.account_name=live.account_name;
    else value.upstream_user_id=live.upstream_user_id;
    if(item.domain==='review') {
        value.attempt_id=item.attempt_id;
        if(item.evidence.snapshot!==undefined) value.snapshot_digest=digest(item.evidence.snapshot);
        value.review_assets=live.review_assets;
        const snapshot=item.evidence.snapshot as Snapshot|undefined;
        if(item.structured_bytes!=null)
            value.size_summary=measureContent(snapshot?.content ?? {},item.structured_bytes,
                Array.isArray(item.evidence.assets)?item.evidence.assets:[],item.evidence.source_revision,
                'archived_snapshot',new Date().toISOString(),page);
    }
    return value;
}
/** Most account ids one keyword search sends to the database; a name matching more accounts reads the archive in batches instead. */
export const accountSearchLimit=1000;
/**
 * The database lower() follows its locale (a C locale leaves non-ASCII letters alone), JS toLowerCase folds them, so a query with a cased
 * non-ASCII letter could miss rows the batch scan finds. Caseless text (CJK, digits, ASCII punctuation) and ASCII letters fold the same way.
 */
const foldsLikeDatabase=(q:string)=>[...q].every(ch=>ch.charCodeAt(0)<128 || (ch.toLowerCase()===ch && ch.toUpperCase()===ch));
const tenant = (actor:Scope) => {
    if(actor.role==='superadmin') return null;
    requireValue(['admin','dealer'].includes(actor.role) && actor.tenant_id,'tenant_required','运营账号缺少租户范围。','forbidden');
    return actor.tenant_id;
};
export class CaseService {
    constructor(private readonly store:CaseStore, private readonly enrich:EnrichCases, private readonly frozenPolicy?:FrozenPolicyReader,
        private readonly searchAccounts?:SearchCaseAccounts) {}
    /** The keyword filter the archive query can apply; undefined means the caller scans the archive in batches and matches in memory. */
    private async searchPlan(actor:Scope,domain:CaseDomain,q:string):Promise<CaseSearch|undefined> {
        if(!q || !this.searchAccounts || !foldsLikeDatabase(q)) return undefined;
        const accounts=await this.searchAccounts(actor,domain,q,accountSearchLimit);
        return accounts.truncated ? undefined : {text:q,accountIds:accounts.ids};
    }
    async workflowLink(domain:CaseDomain,id:string,actor:Scope) {
        const item=await this.store.current(domain,id,tenant(actor),managesWorkflows(actor)?undefined:actor.id);
        return item?.work_order_id ? {work_order_id:item.work_order_id,can_open_work_order:true} : {can_open_work_order:false};
    }
    async linkPublishedOrders(actor:Scope,items:JsonObject[]) {
        const reviewIds=items.flatMap(row=>typeof row.published_review_id==='string'?[row.published_review_id]:[]);
        const orders=reviewIds.length?await this.store.publishedOrders(reviewIds,tenant(actor),managesWorkflows(actor)?undefined:actor.id):[];
        const byReview=new Map(orders.map(order=>[order.review_id,order.work_order_id]));
        return items.map(({published_review_id,...row})=>{
            const order=typeof published_review_id==='string'?byReview.get(published_review_id):undefined;
            return order?{...row,work_order_id:order}:row;
        });
    }
    async receive(event:CaseArchiveEvent) {
        if(event.status==='exposure_observed') {
            requireValue(event.domain==='review' && event.operation==null && event.ai_evidence===undefined &&
                event.outcome.evidence==='client_http_response',
                'invalid_case_event','交付回执必须关联审核轮次。');
            return this.store.receive(event,digest(event));
        }
        if(event.ai_evidence!==undefined) {
            requireValue(event.domain==='review' && event.operation==null && event.ai_evidence &&
                typeof event.ai_evidence==='object' && !Array.isArray(event.ai_evidence) &&
                Object.keys(event.ai_evidence).length>0,'invalid_case_event','AI 证据必须关联审核轮次。');
            return this.store.receive(event,digest(event),caseModeration(event.ai_evidence));
        }
        const target=event.evidence.target_evidence as JsonObject|undefined;
        if(event.domain==='report' && target && typeof target.text_sha256==='string') {
            requireValue(/^[0-9a-f]{64}$/.test(target.text_sha256),'invalid_case_event','举报证据摘要无效。');
            if('text' in target) requireValue(typeof target.text==='string' && target.redacted!==true &&
                createHash('sha256').update(target.text).digest('hex')===target.text_sha256,
                'invalid_case_event','举报证据与摘要不一致。');
            else requireValue(target.redacted===true,'invalid_case_event','举报证据缺少正文或清除凭据。');
            // Once C erases text, a retry of an old event carries only its original commitment.
            return this.store.receive(event,digest({...event,evidence:{...event.evidence,target_evidence:{text_sha256:target.text_sha256}}}));
        }
        const eligible = event.domain==='review' && event.status==='pending' &&
            (event.evidence.source==='generation'||['public','unlisted'].includes(String(event.evidence.requested_visibility)));
        const policy = eligible ? await this.frozenPolicy?.(event.tenant_id,frozenScene(event.evidence)) : undefined;
        return this.store.receive(event,digest(event),undefined,policy);
    }
    confirmWorkflowReceipt(actor:Scope,path:string,key:string,body:JsonObject,result:unknown){
        const method='POST';
        return this.store.confirmReplay({actor,method,path,key,body,operation:caseCommandOperation(actor,key,method,path,body),
            fingerprint:digest([method,path,body,tenant(actor),actor.role])},result);
    }
    async archive(domain:CaseDomain,id:string,request:CaseRequest) {
        const scope=tenant(request.actor), {limit,cursor}=pagination({get:key=>request.query[key]??null});
        const rows=await this.store.history(domain,id,scope,cursor,limit+1,managesWorkflows(request.actor)?undefined:request.actor.id);
        requireValue(cursor || rows.length,'not_found','内容不存在或无权访问。','missing');
        requireValue(!rows.some(r=>r.domain==='review' && r.evidence.source==='generation'),'not_found','内容不存在或无权访问。','missing');
        const items=rows.slice(0,limit);
        const decisions=items.length?await this.store.decisions(domain,id,items.map(x=>x.attempt_id),scope):[];
        return {items:items.map(item=>{
            const {evidence,...rest}=item;
            const files=Array.isArray(evidence.assets)?evidence.assets.map(({id,width,height,bytes})=>({id,width,height,bytes})):undefined;
            return {...rest,...(domain==='review' && evidence.snapshot!==undefined?{snapshot_digest:digest(evidence.snapshot)}:{}),evidence:{...evidence,...(files?{assets:files}:{})},
                decisions:decisions.filter(d=>d.attempt_id===item.attempt_id)};
        }),next_cursor:rows.length>limit?items[limit-1].attempt_id:null};
    }
    async read(domain:CaseDomain,id:string|undefined,request:CaseRequest) {
        const scope=tenant(request.actor), resource={review:'reviews',creator:'creators',report:'reports',participation:'participations',withdrawal:'withdrawals',support:'tickets',payment_review:'payment-reviews',notice_grant:'notice-batches',creator_settlement:'creator-adjustments'}[domain];
        const filters=operationFilters(resource,request.query);
        const cursor=filters.cursor;
        const order = !id && resource ? readListSort(resource,request.query.sort,cursor,operationSortFields[resource]) : undefined;
        const {limit}=pagination({get:key=>key==='cursor' ? (order ? null : cursor) : request.query[key]??null});
        if(id) {
            const item=await this.store.current(domain,id,scope,managesWorkflows(request.actor)?undefined:request.actor.id);
            requireValue(item && !(domain==='review' && item.evidence.source==='generation'),'not_found','内容不存在或无权访问。','missing');
            const [live]=await this.enrich(request.actor,domain,[id]);
            requireValue(live?.id===id,'not_found','内容不存在或无权访问。','missing');
            return project(item,live,false);
        }
        const status=request.query.statuses != null ? filters.status : text(request.query.status||'','status',30);
        const q=domain==='review'?text((request.query.q||'').trim(),'q',200).toLowerCase():'';
        const result:JsonObject[]=[];
        const search=await this.searchPlan(request.actor,domain,q);
        const sizes=domain==='review' ? new PageContentSizes() : undefined;
        const ranked=order && domain==='review' && needsAssetMeasurement(order.field) ? new MeasuredSizePage<ArchivedCase>(order,limit) : undefined;
        let position=ranked ? '' : cursor, positionOrder=ranked ? undefined : order, next:string|null=null;
        while(result.length<=limit) {
            const take=ranked || (q && !search) ? 100 : Math.min(101,limit+1-result.length);
            const files=await this.store.list(domain,scope,position,status,take,managesWorkflows(request.actor)?undefined:request.actor.id,positionOrder,filters.visibility,filters.facets.target_type,search);
            if(files.length===0) break;
            const live=new Map((await this.enrich(request.actor,domain,files.map(f=>f.case_id),!ranked)).map(x=>[x.id,x]));
            for(const item of files) {
                const info=live.get(item.case_id);
                if(!info) continue; // Old list used an inner join and a live tenant predicate.
                if(q) {
                    const row=item.evidence, snapshot=row.snapshot as { name?:string }|undefined;
                    if(![snapshot?.name,info.account_name,item.case_id,row.work_id,row.publication_id,item.account_id]
                        .filter(x=>x!=null).join(' ').toLowerCase().includes(q)) continue;
                }
                if(ranked) {
                    const summary=project(item,info,true).size_summary as Record<string,unknown> | undefined;
                    ranked.add(item.case_id,summary,item);
                    continue;
                }
                result.push(project(item,info,true,result.length<limit?sizes:undefined));
                if(result.length===limit) next=order ? sortCursor(order,item.sort_value!,item.case_id) : item.case_id;
                if(result.length>limit) break;
            }
            ranked?.finishBatch();
            if(files.length<take) break;
            const last=files[files.length-1];
            position=last.case_id;
            if(order && !ranked) positionOrder={...order,after:{value:last.sort_value!,id:last.case_id}};
        }
        if(ranked) {
            const page=ranked.page();
            const live=new Map((page.items.length ? await this.enrich(request.actor,domain,page.items.map(row=>row.case_id)) : []).map(row=>[row.id,row]));
            const items=page.items.flatMap(row=>{
                const info=live.get(row.case_id);
                return info ? [project(row,info,true,sizes)] : [];
            });
            return {items,size_summary:sizes!.summary(),next_cursor:filters.next(page.next_cursor)};
        }
        return {...(sizes?{size_summary:sizes.summary()}:{}),items:result.slice(0,limit), next_cursor:result.length>limit?filters.next(next):null};
    }
    async decide(domain:CaseDomain,id:string,request:CaseRequest,peer:CommandPeer) {
        const scope=tenant(request.actor);
        requireValue(typeof request.requestId==='string' && /^[a-zA-Z0-9_.:-]{8,160}$/.test(request.requestId),
            'idempotency_key_required','写操作需要Idempotency-Key。');
        const normalizedPath=request.path.replace(/\/$/,'');
        const command:CaseCommand={workflowOrderId:request.workflowOrderId,actor:request.actor,method:request.method,path:request.path,key:request.requestId,
            body:request.body,operation:caseCommandOperation(request.actor,request.requestId,request.method,request.path,request.body),fingerprint:digest([request.method,normalizedPath,request.body,scope,request.actor.role])};
        let replay: Awaited<ReturnType<CommandPeer['lookup']>>;
        try { replay=await peer.lookup(); }
        catch(error) {
            // Client serializes every operation for this actor. A committed, conflicting
            // fingerprint proves the reserved instruction cannot ever acquire its key.
            if(peer.keyConflict?.(error)) await this.store.refuseConflictingReplay(command);
            throw error;
        }
        if(replay.found) {
            await this.store.confirmReplay(command,replay.result);
            return replay.result;
        }
        validateCaseDecision(domain,request.body);
        const item=await this.store.current(domain,id,scope);
        requireValue(item,'not_found','内容不存在或无权访问。','missing');
        const attempt=await this.store.reserve(item,command);
        let value:unknown;
        try { value=await peer.execute(attempt.attempt_id); }
        catch(error) {
            const definite=peer.definite(error);
            await this.store.finish(attempt.id,definite?'refused':'unknown',null);
            throw error;
        }
        await this.store.finish(attempt.id,'applied',value);
        return value;
    }
}
