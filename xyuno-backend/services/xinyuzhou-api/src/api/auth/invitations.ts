import { InvitationsService } from '../../business/auth/invitations.js';
import type { InvitationActor } from '../../business/ports/invitations.js';
import { requireValue } from '../../business/rules.js';
import { legacyAsync } from '../failures.js';
export interface InvitationRequest {
    actor: InvitationActor;
    method: string;
    path: string;
    url?: URL;
    body?: unknown;
    requestId?: unknown;
}
const ROOT = '/admin/v1/product/registration-invites';
export class InvitationsController {
    constructor(private readonly service: InvitationsService) { }
    handle({ actor, method, path, url, body, requestId }: InvitationRequest) {
        return legacyAsync(async () => {
            this.service.authorize(actor);
            if (method === 'GET' && path === ROOT) {
                const params = url!.searchParams;
                return this.service.list(actor, params.get('cursor') || '', params.get('policy_tenant_id'),
                    params.get('q') || '', params.get('status') || '', Number(params.get('limit') ?? 50),params.get('sort'));
            }
            const match = /^\/admin\/v1\/product\/registration-invites\/([1-9]\d{0,17})$/.exec(path);
            requireValue((method === 'POST' && path === ROOT) || (match && ['PATCH', 'DELETE'].includes(method)), 'not_found', '邀请码操作不存在。', 'missing');
            return this.service.change(actor, method as 'POST' | 'PATCH' | 'DELETE', path, match?.[1], body, requestId);
        });
    }
}
