import {imageIds,type ImageContent} from '../assets/images.js';
import { createHash } from 'node:crypto';
import { CaseService } from './service.js';
import type { Scope,JsonObject } from '../ports/case-archive.js';
import type { WorkOrder } from '../ports/workflows.js';
import type { Dispatch,ReviewerDirectory } from './workflows.js';
import { BusinessError,requireValue } from '../rules.js';
import type { CaseRequest } from './service.js';
export interface V0PublicationRecord extends JsonObject {id:string;tenant_id:string;account_id:string;status:string;created_at:string;decided_at:string|null;account_name:string;publication_id:string;work_id:string;source_revision:number;snapshot:JsonObject;requested_visibility:string}
export interface V0PublicationAuthority {
    review(id:string):Promise<V0PublicationRecord>;reviews():Promise<V0PublicationRecord[]>;
    reviewers():Promise<{id:string;name:string;role:string;tenant_id:string|null;disabled:boolean}[]>;
    reviewDecision(id:string,body:JsonObject,key:string):Promise<unknown>;
    reviewReceipt(id:string,body:JsonObject,key:string):Promise<{found:false}|{found:true;result:unknown}>;
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class V0Publications {
    constructor(private readonly target:string,private readonly cases:CaseService,private readonly authority:V0PublicationAuthority){}
    directory:ReviewerDirectory=async(tenant,ids)=>{
        const people=await this.authority.reviewers();
        requireValue(ids.every(id=>people.some(p=>p.id===id&&!p.disabled&&(p.role==='superadmin'||p.tenant_id===tenant))),
            'invalid_reviewer','审核人员未启用或不属于所选旧租户。','forbidden');
    };
    async sync(actor:Scope,id?:string){
        const rows=id?[await this.authority.review(id)]:await this.authority.reviews();
        for(const row of rows){
            requireValue(typeof row.id==='string'&&typeof row.publication_id==='string'&&typeof row.tenant_id==='string'&&typeof row.account_id==='string',
                'invalid_legacy_case','旧作品审核缺少稳定轮次或归属。','upstream');
            requireValue(actor.role==='superadmin'||row.tenant_id===actor.tenant_id,'permission_denied','旧作品审核超出当前租户。','forbidden');
            const caseId=hash([this.target,'review',row.tenant_id,row.id]);
            const version=row.status==='pending'?'1':'2';
            // Legacy submissions allocate a new review ID, so that ID is the immutable attempt.
            const evidence={id:row.id,account_id:row.account_id,tenant_id:row.tenant_id,created_at:row.created_at,
                snapshot:row.snapshot,publication_id:row.publication_id,work_id:row.work_id,source_revision:row.source_revision,
                requested_visibility:row.requested_visibility,source:'publication',assets:imageIds(row.snapshot?.content as ImageContent).map(id=>({id})),
                legacy_target_id:this.target,legacy_id:row.id,legacy_attempt:row.id};
            await this.cases.receive({event_id:'v0:'+hash([this.target,'review',row.tenant_id,row.id,version]),domain:'review',case_id:caseId,
                attempt_id:row.id,version,tenant_id:row.tenant_id,account_id:row.account_id,status:row.status,
                submitted_at:row.created_at,recorded_at:row.decided_at??row.created_at,evidence,
                outcome:{status:row.status,reason:row.reason??'',reviewed_by:row.reviewed_by??null}});
        }
        return {synced:rows.length,target_id:this.target};
    }
    async enrich(actor:Scope,ids:string[]) {
        const rows=await this.authority.reviews();
        return rows.filter(row=>ids.includes(hash([this.target,'review',row.tenant_id,row.id])) && (actor.role==='superadmin'||row.tenant_id===actor.tenant_id))
            .map(row=>({id:hash([this.target,'review',row.tenant_id,row.id]),account_name:row.account_name,upstream_user_id:null,review_assets:row.review_assets as JsonObject??{}}));
    }
    async links(actor:Scope,ids:string[]) {
        const rows=await Promise.all(ids.map(id=>this.authority.review(id)));
        return Promise.all(rows.map(async row=>({id:row.id,...await this.cases.workflowLink('review',hash([this.target,'review',row.tenant_id,row.id]),actor)})));
    }
    dispatch(actor:Scope,request:Omit<CaseRequest,'query'>):Dispatch{
        const assertActor=(o:WorkOrder)=>{
            requireValue(o.evidence.legacy_target_id===this.target&&o.domain==='review','invalid_source','该工单不属于当前旧来源。','forbidden');
            requireValue(o.command?.actor.id===actor.id&&o.command.actor.role===actor.role&&(o.command.actor.tenant_id??null)===(actor.tenant_id??null),
                'original_actor_required','须由原审核身份核实该决定，不能替换执行身份。','forbidden');
        };
        const payload=(o:WorkOrder)=>({status:o.command!.body.status,reason:o.command!.body.reason,age_rating:o.command!.body.age_rating,expectedAttempt:o.evidence.legacy_attempt});
        const lookup=async(o:WorkOrder)=>{assertActor(o);return this.authority.reviewReceipt(String(o.evidence.legacy_id),payload(o),o.command!.key);};
        return {lookup,execute:async o=>{
            assertActor(o);const cmd=o.command!;
            return this.cases.decide('review',o.case_id,{...request,actor,method:'POST',path:cmd.path,requestId:cmd.key,body:cmd.body,query:{},workflowOrderId:o.id},{
                lookup:()=>lookup(o),
                execute:async attempt=>{
                    requireValue(attempt===String(o.evidence.legacy_attempt),'case_superseded','原作品审核轮次已失效。','conflict');
                    const current=await this.authority.review(String(o.evidence.legacy_id));
                    requireValue(current.tenant_id===o.tenant_id&&current.id===o.evidence.legacy_attempt,
                        'case_superseded','旧作品审核已进入新轮次，原工单不可执行。','conflict');
                    requireValue(current.status==='pending','external_processed','旧作品审核已由其他入口处理，本工单未获得执行回执。','conflict');
                    return this.authority.reviewDecision(current.id,payload(o),cmd.key);
                },definite:error=>definite(error),keyConflict:error=>error instanceof Error&&'code' in error&&error.code==='idempotency_conflict',
            });
        },definite,message:error=>error instanceof Error?error.message:'动作结果待核实。'};
    }
}
function definite(error:unknown){return error instanceof BusinessError?['invalid','missing','forbidden','conflict'].includes(error.kind):
    typeof error==='object'&&error!==null&&'status' in error&&typeof error.status==='number'&&error.status>=400&&error.status<500&&error.status!==408;}
