import { measureContent, PageContentSizes } from '../product/content-size.js';
import type { Snapshot } from '../ports/works.js';
import { managesWorkflows } from './workflow-access.js';
import { createHash } from 'node:crypto';
import { caseCommandOperation,type CaseArchiveEvent } from '../../shared/case-archive.js';
import { validateCaseDecision } from '../product/case-decision-input.js';
import { pagination } from '../product/values.js';
import { requireValue, text } from '../rules.js';
import type { CaseDomain, CaseStore, Scope, ArchivedCase, JsonObject, CaseCommand, EnrichCases, LiveCaseFields } from '../ports/case-archive.js';

function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort()
        .map(k=>[k,canonical((value as JsonObject)[k])]));
    return value;
}
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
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
};
const immutable: Record<CaseDomain,string[]> = {
    support:['subject','messages'],
    review:['snapshot','source_revision','work_id','publication_id','requested_visibility'],
    creator:['statement'],report:['reason','target_type','target_id','target_account_id'],
    participation:['evidence','activity_id'],withdrawal:['amount','mode'],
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
    value.id=item.case_id;
    value.tenant_id=item.tenant_id;
    if(list) value.account_name=live.account_name;
    else value.upstream_user_id=live.upstream_user_id;
    if(item.domain==='review') {
        value.review_assets=live.review_assets;
        const snapshot=item.evidence.snapshot as Snapshot|undefined;
        if(item.structured_bytes!=null)
            value.size_summary=measureContent(snapshot?.content ?? {},item.structured_bytes,
                Array.isArray(item.evidence.assets)?item.evidence.assets:[],item.evidence.source_revision,
                'archived_snapshot',new Date().toISOString(),page);
    }
    return value;
}
const tenant = (actor:Scope) => {
    if(actor.role==='superadmin') return null;
    requireValue(['admin','dealer'].includes(actor.role) && actor.tenant_id,'tenant_required','运营账号缺少租户范围。','forbidden');
    return actor.tenant_id;
};
export class CaseService {
    constructor(private readonly store:CaseStore, private readonly enrich:EnrichCases) {}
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
        return this.store.receive(event,digest(event));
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
            return {...rest,evidence:{...evidence,...(files?{assets:files}:{})},
                decisions:decisions.filter(d=>d.attempt_id===item.attempt_id)};
        }),next_cursor:rows.length>limit?items[limit-1].attempt_id:null};
    }
    async read(domain:CaseDomain,id:string|undefined,request:CaseRequest) {
        const scope=tenant(request.actor), {limit,cursor}=pagination({get:key=>request.query[key]??null});
        if(id) {
            const item=await this.store.current(domain,id,scope,managesWorkflows(request.actor)?undefined:request.actor.id);
            requireValue(item && !(domain==='review' && item.evidence.source==='generation'),'not_found','内容不存在或无权访问。','missing');
            const [live]=await this.enrich(request.actor,domain,[id]);
            requireValue(live?.id===id,'not_found','内容不存在或无权访问。','missing');
            return project(item,live,false);
        }
        const status=text(request.query.status||'','status',30);
        const q=domain==='review'?text((request.query.q||'').trim(),'q',200).toLowerCase():'';
        const result:JsonObject[]=[];
        const sizes=domain==='review' ? new PageContentSizes() : undefined;
        let position=cursor;
        while(result.length<=limit) {
            const take=q ? 100 : Math.min(101,limit+1-result.length);
            const files=await this.store.list(domain,scope,position,status,take,managesWorkflows(request.actor)?undefined:request.actor.id);
            if(files.length===0) break;
            const live=new Map((await this.enrich(request.actor,domain,files.map(f=>f.case_id))).map(x=>[x.id,x]));
            for(const item of files) {
                const info=live.get(item.case_id);
                if(!info) continue; // Old list used an inner join and a live tenant predicate.
                if(q) {
                    const row=item.evidence, snapshot=row.snapshot as { name?:string }|undefined;
                    if(![snapshot?.name,info.account_name,item.case_id,row.work_id,row.publication_id,item.account_id]
                        .filter(x=>x!=null).join(' ').toLowerCase().includes(q)) continue;
                }
                result.push(project(item,info,true,result.length<limit?sizes:undefined));
                if(result.length>limit) break;
            }
            if(files.length<take) break;
            position=files[files.length-1].case_id;
        }
        return {...(sizes?{size_summary:sizes.summary()}:{}),items:result.slice(0,limit), next_cursor:result.length>limit?result[limit-1].id:null};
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
