import type { IncomingMessage } from 'node:http';
import type { AdminAuthorization, AdminPrincipal } from '../../business/auth/admin-authorization.js';
import { legacyAsync } from '../failures.js';
export class AdminAuthorizationController {
    constructor(private readonly service: AdminAuthorization) { }
    administrator(request: Pick<IncomingMessage, 'headers'>) { return legacyAsync(() => this.service.administrator(request.headers.authorization)); }
    registration(request: Pick<IncomingMessage, 'headers'>, actor: AdminPrincipal, appId: string) { return legacyAsync(() => this.service.registration(request.headers.authorization, actor, appId)); }
}
