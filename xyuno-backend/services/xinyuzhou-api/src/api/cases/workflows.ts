import type { WorkflowService, ReviewerDirectory } from '../../business/cases/workflows.js';
import type { CaseService } from '../../business/cases/service.js';
import type { AdminRequest } from '../router.js';
import { BusinessError } from '../errors.js';
import { asHttpFailure,legacyAsync } from '../failures.js';
import { forwardAdmin,lookupAdminReplay,type AdminPeer } from '../review-http.js';

export const isWorkflowPath=(p:string)=>/^\/admin\/v1\/product\/(workflows|work-orders)(?:\/|$)/.test(p);
export function workflowAdmin(service:WorkflowService,cases:CaseService,peer:AdminPeer|undefined,input:AdminRequest,reviewers:ReviewerDirectory){
    return legacyAsync(async()=>{
        if(input.method==='GET' && input.path.replace(/\/$/,'')==='/admin/v1/product/work-orders/summary')
            return service.summary(input.actor);
        if(input.method==='GET' && input.path.replace(/\/$/,'')==='/admin/v1/product/work-orders/workbench')
            return service.workbench(input.actor);
        const match=/^\/admin\/v1\/product\/(workflows|work-orders)(?:\/([\da-f-]{36})(?:\/(draft|publish|disable|claim|assign|check|decide|reconcile))?)?\/?$/.exec(input.path);
        if(!match) throw new BusinessError(404,'not_found','接口不存在。');
        const [,kind,id,op]=match;
        const search = input.url.searchParams;
        const query = {
            sort: search.get('sort') ?? undefined, limit: search.get('limit') ?? undefined, cursor: search.get('cursor') ?? undefined,
            domain: search.get('domain') ?? undefined, queue: search.get('queue') ?? undefined,
            source: search.get('source') ?? undefined,
        };
        const request={actor:input.actor,query,body:input.body,key:input.requestId,path:input.path.replace(/\/$/,'')};
        if(kind==='workflows'){
            if(input.method==='GET'&&!id) return service.flows(request);
            if(input.method==='POST'&&(!id||['draft','publish','disable'].includes(op))) return service.changeFlow(request,id,op,reviewers);
        }else{
            if(input.method==='GET'&&!op) return id?service.detail(id,input.actor):service.orders(request);
            if(input.method==='POST'&&id&&['claim','assign','check','decide','reconcile'].includes(op)){
                return service.changeOrder(request,id,op,{
                    async lookup(o){
                        const cmd=o.command!;
                        const actor={...cmd.actor,tenant_id:cmd.actor.tenant_id??null};
                        const replay=await lookupAdminReplay(peer,{...input,actor,method:'POST',body:cmd.body,path:cmd.path,url:new URL(cmd.path,input.url),requestId:cmd.key});
                        if(replay.found) await cases.confirmWorkflowReceipt(actor,cmd.path,cmd.key,cmd.body,replay.result);
                        return replay;
                    },
                    async execute(o){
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
        throw new BusinessError(405,'method_not_allowed','该入口不支持此操作。');
    });
}
