import { BusinessError } from '../errors.js';
import { legacyAsync as generationHttpResult } from '../failures.js';
import type { AdminRequest } from '../router.js';
import type { SupportEventPage } from './support-socket.js';
type SupportActor = AdminRequest['actor'];
interface SupportEventDependencies {
    ready: Promise<unknown>;
    restrictedSupport: { authenticate(token: string): Promise<SupportActor> };
    adminAuthorization: { administrator(request: { headers: { authorization: string } }): Promise<SupportActor> };
    dispatchAdmin(input: AdminRequest): Promise<unknown>;
}
/**
 * Support ticket event reads for the Client runtime. Both readers wait for readiness before any
 * authentication. The HTTP reader (restricted operator token, read by Business Admin over the internal
 * listener) authenticates again after the read and compares id and tenant_id. The WebSocket reader
 * authenticates once per read. Neither trusts an actor_id carried by the page. Kept separate from the
 * Business Admin copy in runtime/business-admin.ts, which also compares role and forwards to a peer.
 */
export function supportEventReaders({ ready, restrictedSupport, adminAuthorization, dispatchAdmin }: SupportEventDependencies) {
    const forToken=async(token:string,after:number|null)=>{
        await ready;
        const actor=await generationHttpResult(()=>restrictedSupport.authenticate(token));
        const url=new URL('/admin/v1/product/tickets/events','http://localhost');
        if(after!==null)url.searchParams.set('after_seq',String(after));
        const page=await dispatchAdmin({actor,method:'GET',path:url.pathname,url,body:{},requestId:undefined});
        const fresh=await generationHttpResult(()=>restrictedSupport.authenticate(token));
        if(fresh.id!==actor.id || fresh.tenant_id!==actor.tenant_id)throw new BusinessError(403,'permission_denied','权限已变更。');
        return {...page as Omit<SupportEventPage,'actor_id'>,actor_id:actor.id};
    };
    const forSocket=async(token:string,after:number|null)=>{
        await ready;
        const actor=await adminAuthorization.administrator({headers:{authorization:'Bearer '+token}});
        const url=new URL('/admin/v1/product/tickets/events','http://localhost');
        if(after!==null)url.searchParams.set('after_seq',String(after));
        const page=await dispatchAdmin({actor,method:'GET',path:url.pathname,url,body:{},requestId:undefined});
        return {...page as Omit<SupportEventPage,'actor_id'>,actor_id:actor.id};
    };
    return { forToken, forSocket };
}
