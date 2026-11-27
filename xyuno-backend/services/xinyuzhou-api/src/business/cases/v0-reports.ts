import { createHash } from 'node:crypto';
import { CaseService } from './service.js';
import type { Scope,JsonObject } from '../ports/case-archive.js';
import type { WorkOrder } from '../ports/workflows.js';
import type { Dispatch } from './workflows.js';
import { BusinessError,requireValue } from '../rules.js';
import type { CaseRequest } from './service.js';
export interface V0ReportRecord extends JsonObject {id:string;tenant_id:string;account_id:string;revision:number;status:string;created_at:string;target_type:string;target_id:string;target_account_id:string;reason:string}
export interface V0ReportAuthority {
    report(id:string):Promise<V0ReportRecord>;reports():Promise<V0ReportRecord[]>;
    resolveReport(id:string,body:JsonObject,key:string):Promise<unknown>;
    reportReceipt(id:string,body:JsonObject,key:string):Promise<{found:false}|{found:true;result:unknown}>;
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Legacy reports have a single immutable submission. Their owner tenant is the target's, not the reporter's. */
export class V0Reports {
    constructor(private readonly target:string,private readonly cases:CaseService,private readonly authority:V0ReportAuthority){}
    async sync(actor:Scope,id?:string){
        const rows=id?[await this.authority.report(id)]:await this.authority.reports();
        for(const row of rows){
            requireValue(Number.isSafeInteger(row.revision)&&row.revision>0&&typeof row.tenant_id==='string'&&typeof row.account_id==='string',
                'invalid_legacy_case','旧举报缺少稳定版本或归属。','upstream');
            requireValue(actor.role==='superadmin'||row.tenant_id===actor.tenant_id,'permission_denied','旧举报超出当前租户。','forbidden');
            const caseId=hash([this.target,'report',row.tenant_id,row.id]);
            const evidence={id:row.id,account_id:row.account_id,tenant_id:row.tenant_id,reason:row.reason,created_at:row.created_at,
                target_type:row.target_type,target_id:row.target_id,target_account_id:row.target_account_id,
                legacy_target_id:this.target,legacy_id:row.id,legacy_revision:1};
            await this.cases.receive({event_id:'v0:'+hash([this.target,'report',row.tenant_id,row.id,row.revision]),domain:'report',case_id:caseId,
                attempt_id:row.id,version:String(row.revision),tenant_id:row.tenant_id,account_id:row.account_id,status:row.status,
                submitted_at:row.created_at,recorded_at:typeof row.resolved_at==='string'?row.resolved_at:row.created_at,evidence,
                outcome:{status:row.status,resolution:row.resolution??'',reviewed_by:row.reviewed_by??null}});
        }
        return {synced:rows.length,target_id:this.target};
    }
    dispatch(actor:Scope,request:Omit<CaseRequest,'query'>):Dispatch{
        const assertActor=(o:WorkOrder)=>{
            requireValue(o.evidence.legacy_target_id===this.target&&o.domain==='report','invalid_source','该工单不属于当前旧举报来源。','forbidden');
            requireValue(o.command?.actor.id===actor.id&&o.command.actor.role===actor.role&&(o.command.actor.tenant_id??null)===(actor.tenant_id??null),
                'original_actor_required','须由原审核身份核实该决定，不能替换执行身份。','forbidden');
        };
        const payload=(o:WorkOrder)=>{
            const action=o.command!.body.action;
            requireValue(['none','hide','suspend'].includes(String(action)),'invalid_action','旧举报仅支持不处罚、下架或停用账号。');
            return {resolution:o.command!.body.resolution,action,expectedRevision:o.evidence.legacy_revision};
        };
        const lookup=async(o:WorkOrder)=>{assertActor(o);return this.authority.reportReceipt(String(o.evidence.legacy_id),payload(o),o.command!.key);};
        return {lookup,execute:async o=>{
            assertActor(o);const cmd=o.command!;
            return this.cases.decide('report',o.case_id,{...request,actor,method:'POST',path:cmd.path,requestId:cmd.key,body:cmd.body,query:{},workflowOrderId:o.id},{
                lookup:()=>lookup(o),execute:async attempt=>{
                    requireValue(attempt===String(o.evidence.legacy_id),'case_superseded','原举报已失效。','conflict');
                    const current=await this.authority.report(String(o.evidence.legacy_id));
                    requireValue(current.tenant_id===o.tenant_id&&current.revision===o.evidence.legacy_revision,
                        'case_superseded','旧举报已变更，原工单不可执行。','conflict');
                    requireValue(current.status==='open','external_processed','旧举报已由其他入口处理，本工单未获得执行回执。','conflict');
                    return this.authority.resolveReport(current.id,payload(o),cmd.key);
                },definite,keyConflict:error=>error instanceof Error&&'code' in error&&error.code==='idempotency_conflict',
            });
        },definite,message:error=>error instanceof Error?error.message:'动作结果待核实。'};
    }
}
function definite(error:unknown){return error instanceof BusinessError?['invalid','missing','forbidden','conflict'].includes(error.kind):
    typeof error==='object'&&error!==null&&'status' in error&&typeof error.status==='number'&&error.status>=400&&error.status<500&&error.status!==408;}
