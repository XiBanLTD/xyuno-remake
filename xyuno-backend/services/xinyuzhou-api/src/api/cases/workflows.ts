import type { WorkOrder } from '../../business/ports/workflows.js';
import type { CreditOrder } from '../../business/product/account-credit-grant.js';
import type { WorkflowService, ReviewerDirectory, Dispatch } from '../../business/cases/workflows.js';
import type { CaseService } from '../../business/cases/service.js';
import type { AdminRequest } from '../router.js';
import { BusinessError } from '../errors.js';
import { asHttpFailure,legacyAsync } from '../failures.js';
import { decodePathSegment } from '../path-segment.js';
import { forwardAdmin,forwardCreditOrder,lookupAdminReplay,type AdminPeer } from '../review-http.js';

function approvedCredit(order:WorkOrder):CreditOrder {
    const evidence = order.evidence;
    const revision = order.command?.body.work_order_revision;
    if (order.conclusion !== 'approved' || order.action !== 'grant_credit' || !order.command ||
        typeof revision !== 'number' || typeof evidence.amount_microcredits !== 'number' ||
        typeof evidence.applicant_id !== 'string' || typeof evidence.reason !== 'string' ||
        typeof evidence.upstream_user_id !== 'string')
        throw new BusinessError(409,'invalid_credit_order','工单缺少已批准的积分申请快照。');
    return {order_id:order.id, account_id:order.account_id, tenant_id:order.tenant_id,
        billing_user_id:evidence.upstream_user_id, applicant_id:evidence.applicant_id, reason:evidence.reason,
        amount_microcredits:evidence.amount_microcredits, work_order_revision:revision, decision:'approved'};
}

// Q13/D3 (T13-11): a path with an empty segment is not a workflow path; only one trailing slash is tolerated.
export const isWorkflowPath=(p:string)=>!p.includes('//')&&/^\/admin\/v1\/product\/(workflows|work-orders)(?:\/|$)/.test(p);
export function workflowAdmin(service:WorkflowService,cases:CaseService,peer:AdminPeer|undefined,input:AdminRequest,reviewers:ReviewerDirectory,caseArchiveToken?:string,dispatch?:Dispatch){
    return legacyAsync(async()=>{
        if(input.method==='GET' && input.path.replace(/\/$/,'')==='/admin/v1/product/work-orders/summary')
            return service.summary(input.actor);
        const route=input.path.replace(/\/$/,'');
        if(route==='/admin/v1/product/work-orders/notices') {
            if(input.method!=='GET') throw new BusinessError(405,'method_not_allowed','该入口不支持此操作。',{allow:['GET']});
            const search=input.url.searchParams, value=(key:string)=>search.get(key) ?? undefined;
            return service.notices(input.actor,{cursor:value('cursor'),limit:value('limit'),unread:value('unread'),event:value('event'),q:value('q')});
        }
        if(route==='/admin/v1/product/work-orders/notices/read') {
            if(input.method!=='POST') throw new BusinessError(405,'method_not_allowed','该入口不支持此操作。',{allow:['POST']});
            return service.markNoticesRead(input.actor,input.body);
        }
        if(input.method==='GET' && input.path.replace(/\/$/,'')==='/admin/v1/product/work-orders/counts') {
            const search=input.url.searchParams, value=(key:string)=>search.get(key) ?? undefined;
            return service.counts({actor:input.actor,body:input.body,key:input.requestId,path:input.path.replace(/\/$/,''),
                query:{domain:value('domain'),activity_date:value('activity_date'),states:value('states'),conclusions:value('conclusions'),
                    source:value('source'),tenant_id:value('tenant_id')}});
        }
        if(input.method==='GET' && input.path.replace(/\/$/,'')==='/admin/v1/product/work-orders/workbench')
            return service.workbench(input.actor);
        if(input.method==='GET' && input.path.replace(/\/$/,'')==='/admin/v1/product/work-orders/workbench/trend')
            return service.workbenchTrend(input.actor,{from:input.url.searchParams.get('from')??undefined,to:input.url.searchParams.get('to')??undefined});
        const workload=/^\/admin\/v1\/product\/work-orders\/workload(?:\/([^/]{1,160}))?\/?$/.exec(input.path);
        if(input.method==='GET' && workload){
            const params=input.url.searchParams;
            const query={from:params.get('from')??undefined,to:params.get('to')??undefined,
                tenant:params.get('tenant')??undefined,source:params.get('source')??undefined};
            return workload[1]?service.workloadDetail({actor:input.actor,query},decodePathSegment(workload[1],'invalid_workload','人员编号编码无效。')):service.workload({actor:input.actor,query});
        }
        const match=/^\/admin\/v1\/product\/(workflows|work-orders)(?:\/([\da-f-]{36})(?:\/(draft|publish|disable|claim|assign|check|decide|reconcile))?)?\/?$/.exec(input.path);
        if(!match) throw new BusinessError(404,'not_found','接口不存在。');
        const [,kind,id,op]=match;
        const search = input.url.searchParams;
        const query = {
            sort: search.get('sort') ?? undefined, limit: search.get('limit') ?? undefined, cursor: search.get('cursor') ?? undefined,
            domain: search.get('domain') ?? undefined, queue: search.get('queue') ?? undefined,
            activity_date: search.get('activity_date') ?? undefined,
            states: search.get('states') ?? undefined, conclusions: search.get('conclusions') ?? undefined,
            source: search.get('source') ?? undefined, tenant_id: search.get('tenant_id') ?? undefined,
        };
        const request={actor:input.actor,query,body:input.body,key:input.requestId,path:input.path.replace(/\/$/,'')};
        if(kind==='workflows'){
            if(input.method==='GET'&&!id) return service.flows(request);
            if(input.method==='POST'&&(!id||['draft','publish','disable'].includes(op))) return service.changeFlow(request,id,op,reviewers);
        }else{
            if(input.method==='GET'&&!op) return id?service.detail(id,input.actor):service.orders(request);
            if(input.method==='POST'&&id&&['claim','assign','check','decide','reconcile'].includes(op)){
                return service.changeOrder(request,id,op,dispatch??{
                    async lookup(o){
                        if(o.domain==='credit_grant')
                            return forwardCreditOrder(peer,caseArchiveToken,input.actor,approvedCredit(o),'receipt',input.parentRequestId);
                        const cmd=o.command!;
                        const actor={...cmd.actor,tenant_id:cmd.actor.tenant_id??null};
                        const replay=await lookupAdminReplay(peer,{...input,actor,method:'POST',body:cmd.body,path:cmd.path,url:new URL(cmd.path,input.url),requestId:cmd.key});
                        if(replay.found) await cases.confirmWorkflowReceipt(actor,cmd.path,cmd.key,cmd.body,replay.result);
                        return replay;
                    },
                    async execute(o){
                        if(o.domain==='credit_grant')
                            return forwardCreditOrder(peer,caseArchiveToken,input.actor,approvedCredit(o),'execute',input.parentRequestId);
                        const cmd=o.command!;
                        const forwarded:AdminRequest={...input,method:'POST',body:cmd.body,path:cmd.path,url:new URL(cmd.path,input.url),requestId:cmd.key};
                        return cases.decide(o.domain,o.case_id,{...forwarded,query:{},workflowOrderId:o.id},{
                            lookup:()=>lookupAdminReplay(peer,forwarded),
                            execute:attempt=>forwardAdmin(peer,{...forwarded,expectedCaseAttempt:attempt}),
                            keyConflict:e=>e instanceof BusinessError && e.code==='idempotency_conflict',
                            definite:e=>e instanceof BusinessError && e.status>=400 && e.status<500 && e.status!==408,
                        });
                    },
                    message:error=>{const e=asHttpFailure(error);return e instanceof BusinessError?e.message:'动作结果待核实。';},
                    definite:error=>{const e=asHttpFailure(error);return e instanceof BusinessError&&e.status>=400&&e.status<500&&e.status!==408;},
                },reviewers);
            }
        }
        const allow=kind==='workflows'
            ?(!id?['GET','POST']:['draft','publish','disable'].includes(op)?['POST']:[])
            :(!op?['GET']:['claim','assign','check','decide','reconcile'].includes(op)?['POST']:[]);
        throw new BusinessError(405,'method_not_allowed','该入口不支持此操作。',{allow});
    });
}
