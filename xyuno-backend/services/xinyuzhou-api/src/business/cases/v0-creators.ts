import { createHash } from 'node:crypto';
import { CaseService } from './service.js';
import type { Scope,JsonObject } from '../ports/case-archive.js';
import type { WorkOrder } from '../ports/workflows.js';
import type { Dispatch,ReviewerDirectory } from './workflows.js';
import { BusinessError,requireValue } from '../rules.js';
import type { CaseRequest } from './service.js';
export interface V0CreatorRecord extends JsonObject {id:string;tenant_id:string;account_id:string;attempt:number;status:string;statement:string;created_at:string;updated_at:string;account_name:string}
export interface V0CreatorAuthority {
    creator(id:string):Promise<V0CreatorRecord>;creators():Promise<V0CreatorRecord[]>;
    reviewers():Promise<{id:string;name:string;role:string;tenant_id:string|null;disabled:boolean;access?:string}[]>;
    decision(id:string,body:JsonObject,key:string):Promise<unknown>;
    receipt(id:string,body:JsonObject,key:string):Promise<{found:false}|{found:true;result:unknown}>;
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class V0Creators {
    constructor(private readonly target:string,private readonly cases:CaseService,private readonly authority:V0CreatorAuthority){}
    directory:ReviewerDirectory=async(tenant,ids)=>{
        const people=await this.authority.reviewers();
        requireValue(ids.every(id=>people.some(p=>p.id===id&&!p.disabled&&p.access!=='review_tickets'&&(p.role==='superadmin'||p.tenant_id===tenant))),
            'invalid_reviewer','审核人员未启用或不属于所选旧租户。','forbidden');
    };
    async sync(actor:Scope,id?:string){
        const rows=id?[await this.authority.creator(id)]:await this.authority.creators();
        for(const row of rows){
            requireValue(Number.isSafeInteger(row.attempt)&&row.attempt>0&&typeof row.tenant_id==='string'&&typeof row.account_id==='string',
                'invalid_legacy_case','旧申请缺少稳定轮次或归属。','upstream');
            requireValue(actor.role==='superadmin'||row.tenant_id===actor.tenant_id,'permission_denied','旧申请超出当前租户。','forbidden');
            const caseId=hash([this.target,row.tenant_id,row.id]);
            const version=BigInt(row.attempt)*2n+(row.status==='pending'?0n:1n);
            // Immutable round evidence and deterministic event IDs make repeated polling idempotent.
            const submitted=typeof row.attempt_submitted_at==='string'?row.attempt_submitted_at:row.created_at;
            const at=row.status==='pending'?submitted:row.updated_at;
            const evidence={id:row.id,account_id:row.account_id,tenant_id:row.tenant_id,statement:row.statement,created_at:submitted,
                target_id:this.target,legacy_id:row.id,legacy_attempt:row.attempt};
            await this.cases.receive({event_id:'v0:'+hash([this.target,row.tenant_id,row.id,String(version)]),domain:'creator',case_id:caseId,
                attempt_id:String(row.attempt),version:String(version),tenant_id:row.tenant_id,account_id:row.account_id,status:row.status,
                submitted_at:submitted,recorded_at:at,evidence,
                outcome:{status:row.status,reason:row.reason??'',reviewed_by:row.reviewed_by??null}});
        }
        return {synced:rows.length,target_id:this.target};
    }
    dispatch(actor:Scope,request:Omit<CaseRequest,'query'>):Dispatch{
        const assertActor=(o:WorkOrder)=>{
            requireValue(o.evidence.target_id===this.target&&o.domain==='creator','invalid_source','该工单不属于当前旧来源。','forbidden');
            requireValue(o.command?.actor.id===actor.id&&o.command.actor.role===actor.role&&(o.command.actor.tenant_id??null)===(actor.tenant_id??null),
                'original_actor_required','须由原审核身份核实该决定，不能替换执行身份。','forbidden');
        };
        const payload=(o:WorkOrder)=>({status:o.command!.body.status,reason:o.command!.body.reason,expectedAttempt:o.evidence.legacy_attempt});
        const lookup=async(o:WorkOrder)=>{assertActor(o);return this.authority.receipt(String(o.evidence.legacy_id),payload(o),o.command!.key);};
        return {lookup,execute:async o=>{
            assertActor(o);const cmd=o.command!;
            return this.cases.decide('creator',o.case_id,{...request,actor,method:'POST',path:cmd.path,requestId:cmd.key,body:cmd.body,query:{},workflowOrderId:o.id},{
                lookup:()=>lookup(o),
                execute:async attempt=>{
                    requireValue(attempt===String(o.evidence.legacy_attempt),'case_superseded','原申请轮次已失效。','conflict');
                    const current=await this.authority.creator(String(o.evidence.legacy_id));
                    requireValue(current.tenant_id===o.tenant_id&&current.attempt===Number(o.evidence.legacy_attempt),
                        'case_superseded','旧申请已进入新轮次，原工单不可执行。','conflict');
                    requireValue(current.status==='pending','external_processed','旧申请已由其他入口处理，本工单未获得执行回执。','conflict');
                    return this.authority.decision(current.id,payload(o),cmd.key);
                },definite:error=>definite(error),keyConflict:error=>error instanceof Error&&'code' in error&&error.code==='idempotency_conflict',
            });
        },definite,message:error=>error instanceof Error?error.message:'动作结果待核实。'};
    }
}
function definite(error:unknown){return error instanceof BusinessError?['invalid','missing','forbidden','conflict'].includes(error.kind):
    typeof error==='object'&&error!==null&&'status' in error&&typeof error.status==='number'&&error.status>=400&&error.status<500&&error.status!==408;}
