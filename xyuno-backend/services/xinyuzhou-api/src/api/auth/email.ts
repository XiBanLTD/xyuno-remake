import type { ManagedAccountSk } from '../../business/auth/managed-account-sk.js';
import type { IncomingMessage } from 'node:http';
import { EmailAuth, normalizeEmail } from '../../business/auth/email.js';
import type { EmailPolicy } from '../../business/ports/email.js';
import { fields, requireValue, BusinessError } from '../../business/rules.js';
import { clientAddress } from './client-address.js';
import { legacyAsync } from '../failures.js';
import type { InvitationsController, InvitationRequest } from './invitations.js';
export class EmailController {
    constructor(private readonly service: EmailAuth, readonly config: EmailPolicy, readonly migrate: () => Promise<void>, private readonly invitations: InvitationsController, private readonly managedSk?: ManagedAccountSk) { }
    key(...parts: unknown[]) { return this.service.key(...parts); }
    capabilities() { return this.service.capabilities(); }
    collect() { return this.service.collect(); }
    createCustomer(input: InvitationRequest) { return legacyAsync(() => this.service.createCustomer(input.actor, input.body, input.requestId)); }
    adminHandle(input: InvitationRequest) { return this.invitations.handle(input); }
    code(email: string, ip: string) { return legacyAsync(() => this.service.code(email, ip)); }
    register(body: unknown, ip: string) { return legacyAsync(() => this.service.register(body, ip)); }
    login(body: unknown, ip: string, appealOnly = false) { return legacyAsync(() => this.service.login(body, ip, appealOnly)); }
    accountSk(input: InvitationRequest, accountId:string) {
        return legacyAsync(async () => {
            requireValue(this.managedSk,'sk_service_unavailable','尚未配置客户密钥管理服务。','unavailable');
            if(input.method==='GET') return this.managedSk.read(input.actor,accountId);
            requireValue(input.method==='POST','method_not_allowed','密钥操作需要 POST。','method_not_allowed');
            return this.managedSk.change(input.actor,accountId,input.body,input.requestId);
        });
    }
    rotateSk(accountId: string, sessionDigest: string, operationId: string) {
        return legacyAsync(() => this.service.rotateSk(accountId, sessionDigest, operationId));
    }
    handle(request: IncomingMessage, url: URL, body: unknown) {
        return legacyAsync(async () => {
            requireValue(!request.headers.origin || request.headers.origin === this.config.publicOrigin, 'origin_not_allowed', '拒绝跨站认证请求。', 'forbidden');
            requireValue(request.headers['sec-fetch-site'] !== 'cross-site', 'origin_not_allowed', '拒绝跨站认证请求。', 'forbidden');
            if (request.method === 'GET' && url.pathname === '/api/v1/auth/capabilities')
                return this.service.capabilities();
            requireValue(request.method === 'POST', 'method_not_allowed', '此认证操作需要 POST。', 'method_not_allowed');
            const ip = clientAddress(request, this.config.trustedProxyAddresses);
            if (url.pathname === '/api/v1/auth/email-code') {
                fields(body, ['email']);
                return this.service.code(normalizeEmail(body.email), ip);
            }
            if (url.pathname === '/api/v1/auth/register')
                return this.service.register(body, ip);
            if (url.pathname === '/api/v1/auth/appeal')
                return this.service.login(body, ip, true);
            if (url.pathname === '/api/v1/auth/login')
                return this.service.login(body, ip);
            throw new BusinessError('missing', 'not_found', '认证接口不存在。');
        });
    }
}
