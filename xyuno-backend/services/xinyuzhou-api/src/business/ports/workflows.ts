import type {ListSort} from './list-sort.js';
import type { JsonObject, Scope } from './case-archive.js';
import type { ModerationRoute } from './moderation-routing.js';
export type WorkflowDomain='review'|'creator'|'report'|'support'|'credit_grant'|'payment_review'|'notice_grant'|'creator_settlement';
export type WorkflowSource='generation'|'publication'|'creator'|'report'|'support'|'credit_grant'|'payment_review'|'notice_grant'|'creator_settlement';
export type WorkflowCheck={id:string;title:string;description:string;required:boolean};
/** sla_hours: optional processing window from submission; frozen with the published version. Overdue is only reported, never acted on. */
export type WorkflowConfig={name:string;reviewers:string[];actions:string[];reasons:string[];checks?:WorkflowCheck[];sla_hours?:number};
export interface Workflow {
    id:string; tenant_id:string; domain:WorkflowDomain; source:WorkflowSource;
    revision:number; version:number; enabled:boolean; draft:WorkflowConfig; published:WorkflowConfig|null;
}
export type WorkState='unconfigured'|'insufficient'|'available'|'assigned'|'executing'|'unknown'|'failed'|'completed'|'superseded';
export type WorkCommand={actor:Scope;path:string;key:string;body:JsonObject};
export interface WorkOrder {
    id:string; domain:WorkflowDomain; source:WorkflowSource; tenant_id:string; case_id:string; attempt_id:string;
    workflow_id:string|null; version:number|null; config:WorkflowConfig|null; assignee:string|null;
    display_title:string|null; account_id:string; status:string; source_version:string; revision:number; state:WorkState; conclusion:string|null;
    action:string|null; reason:string|null; command:WorkCommand|null; operation:string|null; result:unknown;
    error:string|null; evidence:JsonObject; history:JsonObject[]; created_at:string; approved_at:string|null;
    ai_evidence?:{event_id:string;recorded_at:string;evidence:JsonObject;routing?:ModerationRoute & {mode?:"observe"|"enforce"}}[]|null;
    moderation_review?:Extract<ModerationRoute['review'],'standard'|'focused'|'priority'|'await_detection'>|null;
    moderation_pending?:boolean;
}
export interface SupportOrderLink {
    case_id:string; attempt_id:string; tenant_id:string; work_order_id:string; work_order_state:WorkState;
    work_order_conclusion:string|null; work_order_reason:string|null; approved_at:string|null; can_open_work_order:boolean;
}
export type CreditRequestSnapshot={account_id:string;tenant_id:string;upstream_user_id:string;account_name:string;amount_microcredits:number;reason:string;applicant_id:string;operation_id:string};
export interface WorkflowTransaction {
    createCreditRequest(caseId:string,evidence:CreditRequestSnapshot):Promise<string>;
    creditRequest(actor:string,key:string,accountId:string,tenant:string|null):Promise<WorkOrder|undefined>;
    rejectCredit(id:string,reason:string,event:JsonObject):Promise<void>;
    configuredTenant():Promise<string|null>;
    prior(actor:string,key:string,fingerprint:string):Promise<string|undefined>;
    receipt(actor:string,key:string,fingerprint:string,target:string):Promise<void>;
    flow(id:string,tenant:string|null):Promise<Workflow|undefined>;
    create(id:string,tenant:string,domain:WorkflowDomain,source:WorkflowSource,config:WorkflowConfig):Promise<boolean>;
    draft(id:string,config:WorkflowConfig):Promise<void>;
    publish(flow:Workflow,actor:string):Promise<void>;
    disable(flow:Workflow):Promise<void>;
    order(id:string,tenant:string|null):Promise<WorkOrder|undefined>;
    confirmCheck(id:string,event:JsonObject):Promise<void>;
    assign(id:string,assignee:string,event:JsonObject):Promise<void>;
    decide(id:string,conclusion:string,action:string,reason:string,command:WorkCommand,operation:string,event:JsonObject):Promise<void>;
}
export type WorkbenchOrder=Pick<WorkOrder,'id'|'source'|'display_title'|'created_at'|'approved_at'>;
export type WorkbenchActivity={order_id:string; title:string|null; event:string; at:string; conclusion?:string|null};
export interface PersonalWorkbench {
    trend:{day:string;pending:number;handled:number}[];
    mine:WorkbenchOrder[]; available:WorkbenchOrder[]; mine_count:number; available_count:number;
    messages:(WorkbenchActivity & {read:boolean})[]; recent:WorkbenchActivity[]; unread_count:number;
    yesterday:{date:string;claimed:number;assigned:number;handled:number;reviewed:number;approved:number;rejected:number;upheld:number;dismissed:number};
}
export const ACTIVE_GAP_MINUTES=15;
export const ACTIVE_TAIL_MINUTES=5;
export type WorkloadWindow={from:string;to:string};
export type WorkloadDay={day:string;handled:number;decided:number;active_seconds:number;holding_end:number};
export interface WorkloadPerson {
    admin_id:string; conclusions:{approved:number;rejected:number;upheld:number;dismissed:number};
    check_issues:number; transferred_in:number; transferred_out:number;
    holding:number; oldest_holding_since:string|null; exception:number;
    duration_median_seconds:number|null; duration_p90_seconds:number|null; daily:WorkloadDay[];
}
export interface WorkloadSnapshot {people:WorkloadPerson[]; duration_median_seconds:number|null}
export interface WorkloadDetailExtras {
    by_source:{day:string;source:WorkflowSource;handled:number}[];
    holding:{id:string;source:WorkflowSource;display_title:string|null;assigned_at:string|null}[];
    recent:{order_id:string;title:string|null;event:string;at:string;conclusion:string|null}[];
}
/** The review outcome of one case round as Client may read it back; reviewer identities stay in Business. */
export interface CaseResultRow {
    domain:string; case_id:string; attempt_id:string; case_status:string; submitted_at:string;
    order_id:string|null; state:string|null; conclusion:string|null; action:string|null; reason:string|null; decided_at:string|null;
}
export interface NoticeKey { order_id:string; event:string; at:string }
export interface WorkOrderNotice extends NoticeKey { title:string; read:boolean }
export interface NoticePosition { at:string; order_id:string; seq:string }
/** Per-queue totals under the same scope and filters as the work-order list. */
export type WorkOrderCounts = Record<'all'|'team'|'available'|'mine'|'unassigned'|'exception'|'completed'|'handled'|'reviewed'|'due_soon'|'overdue', number>;
export interface WorkflowStore {
    transaction<T>(fn:(tx:WorkflowTransaction)=>Promise<T>):Promise<T>;
    supportCandidateTenants(tenants:string[],actor:string):Promise<string[]>;
    supportLinks(ids:string[],tenant:string|null,viewer:string|null,attempt?:string):Promise<SupportOrderLink[]>;
    flows(tenant:string|null,cursor:string,limit:number):Promise<Workflow[]>;
    orders(scope:string|null,viewer:string|null,domain:string,source:string,queue:string,actor:string,cursor:string,limit:number,order?:ListSort,states?:string,conclusions?:string,activityDate?:string):Promise<WorkOrder[]>;
    workbench(tenant:string|null,viewer:string|null,actor:string):Promise<PersonalWorkbench>;
    workbenchTrend(tenant:string|null,viewer:string|null,actor:string,window:WorkloadWindow):Promise<PersonalWorkbench['trend']>;
    workload(tenant:string|null,window:WorkloadWindow,source:string):Promise<WorkloadSnapshot>;
    workloadDetail(tenant:string|null,window:WorkloadWindow,source:string,admin:string):Promise<WorkloadDetailExtras>;
    summary(tenant:string|null,viewer:string|null,actor:string):Promise<{source:WorkflowSource;team:number;mine:number;available:number;unassigned:number;exception:number}[]>;
    notices(tenant:string|null,viewer:string|null,actor:string,after:NoticePosition|null,limit:number,filter:{unread:boolean;event:string;q:string}):Promise<(WorkOrderNotice & {seq:string})[]>;
    /** Removes read marks older than the retention window; an expired mark only makes an old notice show as unread. */
    purgeNoticeReads(days:number):Promise<number>;
    markNoticesRead(tenant:string|null,viewer:string|null,actor:string,mark:{items:NoticeKey[]}|{before:string}):Promise<number>;
    counts(tenant:string|null,viewer:string|null,actor:string,domain:string,source:string,states:string,conclusions:string,activityDate:string):Promise<WorkOrderCounts>;
    order(id:string,tenant:string|null):Promise<WorkOrder|undefined>;
    finish(id:string,state:'failed'|'unknown'|'completed',message:string|null,result:unknown):Promise<void>;
    generationCaseResults(tenant:string,ids:string[]):Promise<Pick<CaseResultRow,'case_id'|'order_id'|'state'|'conclusion'>[]>;
    caseResult(domain:string,caseId:string,attemptId:string|null,tenant:string|null):Promise<CaseResultRow|undefined>;
}
