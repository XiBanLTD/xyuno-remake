import { restrictedSupportPath } from './support-path.js';
import { requireValue } from '../errors.js';
import type { IncomingMessage } from 'node:http';
import type { AdminAuthorization, AdminPrincipal } from '../../business/auth/admin-authorization.js';
import { legacyAsync } from '../failures.js';
export class AdminAuthorizationController {
    constructor(private readonly service: AdminAuthorization,private readonly restricted?:(token:string)=>Promise<AdminPrincipal>) { }
    async scoped(request:Pick<IncomingMessage,'headers'|'method'>,url:URL){
        const token=request.headers.authorization?.slice(7);
        if(request.headers.authorization?.startsWith('Bearer mk-ops-')){
            requireValue(this.restricted && restrictedSupportPath(request.method??'GET',url.pathname),'permission_denied','此运营身份仅可处理作品审核和客服工单。',403);
            return this.restricted!(token!);
        }
        return this.administrator(request);
    }
    administrator(request: Pick<IncomingMessage, 'headers'>) { return legacyAsync(() => this.service.administrator(request.headers.authorization)); }
    registration(request: Pick<IncomingMessage, 'headers'>, actor: AdminPrincipal, appId: string) { return legacyAsync(() => this.service.registration(request.headers.authorization, actor, appId)); }
}
