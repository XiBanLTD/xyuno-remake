import type { WorkflowService } from '../../business/cases/workflows.js';
import { BusinessError, fields, requireValue } from '../errors.js';
import { legacyAsync } from '../failures.js';
import { forwardAdmin, type AdminPeer } from '../review-http.js';
import type { AdminRequest } from '../router.js';

const ticketPath=/^\/admin\/v1\/product\/tickets(?:\/([^/]+)(?:\/(ensure-review|decision))?)?\/?$/;
export function supportReviewPath(input:AdminRequest) {
    const match=ticketPath.exec(input.path);
    return !!match && (input.method==='GET' && !match[2] || !!match[2]);
}

export async function supportReviewAdmin(service:WorkflowService|undefined,peer:AdminPeer|undefined,input:AdminRequest) {
    const [,id,action]=ticketPath.exec(input.path)!;
    if(action==='decision')
        throw new BusinessError(409,'workflow_decision_required','请在审核工单中处理客服工单。');
    if(!service && !action) return forwardAdmin(peer,input);
    if(!service) throw new BusinessError(503,'case_archive_required','客服审核需要先启用案卷归档。');
    if(!action) {
        const result=await forwardAdmin(peer,input);
        return legacyAsync(async()=>id?(await service.supportTickets(input.actor,[result]))[0]
            :{...result,items:await service.supportTickets(input.actor,result.items)});
    }
    if(input.method!=='POST') throw new BusinessError(405,'method_not_allowed','该入口仅支持 POST。',{allow:['POST']});
    fields(input.body,[]);
    requireValue(typeof input.requestId==='string' && /^[a-zA-Z0-9_.:-]{8,160}$/.test(input.requestId),
        'idempotency_key_required','写操作需要 Idempotency-Key。');
    const path='/admin/v1/product/tickets/'+id;
    const ticket=await forwardAdmin(peer,{...input,path,url:new URL(path,input.url),method:'GET'});
    return legacyAsync(()=>service.ensureSupport({actor:input.actor,body:input.body,key:input.requestId,path:input.path.replace(/\/$/,''),query:{}},ticket,()=>forwardAdmin(peer,input)));
}
