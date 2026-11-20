import type { AdminRequest } from '../router.js';
import { adminQuery } from '../product/operations-admin.js';
import { BusinessError } from '../errors.js';
import { legacyAsync } from '../failures.js';
import { forwardAdmin,lookupAdminReplay,type AdminPeer } from '../review-http.js';
import type { CaseDomain } from '../../business/ports/case-archive.js';
import type { CaseService } from '../../business/cases/service.js';
const domains:Record<string,CaseDomain>={reviews:'review',creators:'creator',reports:'report',participations:'participation',withdrawals:'withdrawal'};
export function caseAdmin(service:CaseService,peer:AdminPeer|undefined,input:AdminRequest):Promise<unknown> {
    if(input.method==='GET' && /^\/admin\/v1\/product\/publications(?:\/[^/]+)?\/?$/.test(input.path)) {
        return legacyAsync(async()=>{
            const data=await forwardAdmin(peer,input);
            if(Array.isArray(data.items)) return {...data,items:await service.linkPublishedOrders(input.actor,data.items)};
            const [item]=await service.linkPublishedOrders(input.actor,[data]);
            return item;
        });
    }
    const match=/^\/admin\/v1\/product\/(reviews|creators|reports|participations|withdrawals)(?:\/([^/]+)(?:\/(archive|decision|resolve))?)?\/?$/.exec(input.path);
    if(!match) return forwardAdmin(peer,input);
    const domain=domains[match[1]], id=match[2], action=match[3];
    const request={...input,query:adminQuery(input.url.searchParams)};
    if(input.method==='GET' && action==='archive') return legacyAsync(()=>service.archive(domain,id,request));
    if(input.method==='GET' && !action) return legacyAsync(()=>service.read(domain,id,request));
    if((input.method==='POST'||input.method==='PATCH') && id && action===(domain==='report'?'resolve':'decision')) {
        return legacyAsync(()=>service.decide(domain,id,request,{
            lookup:()=>lookupAdminReplay(peer,input),
            execute:attempt=>forwardAdmin(peer,{...input,expectedCaseAttempt:attempt}),
            keyConflict:e=>e instanceof BusinessError && e.status===409 && e.code==='idempotency_conflict',
            definite:e=>e instanceof BusinessError && e.status>=400 && e.status<500 && e.status!==408,
        }));
    }
    return forwardAdmin(peer,input);
}
