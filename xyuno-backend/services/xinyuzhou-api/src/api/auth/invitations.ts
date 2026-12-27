import { InvitationsService } from '../../business/auth/invitations.js';
import type { InvitationActor } from '../../business/ports/invitations.js';
import { requireValue } from '../../business/rules.js';
import { legacyAsync } from '../failures.js';
import { runSegments, when, type Segment } from '../route-table.js';
export interface InvitationRequest {
    actor: InvitationActor;
    method: string;
    path: string;
    url?: URL;
    body?: unknown;
    requestId?: unknown;
}
const ROOT = '/admin/v1/product/registration-invites';
const invitePath = /^\/admin\/v1\/product\/registration-invites\/([1-9]\d{0,17})$/;
export class InvitationsController {
    private readonly segments: Segment<InvitationRequest>[];
    constructor(private readonly service: InvitationsService) {
        this.segments = [{
            name: 'registration invites',
            routes: [
                when(({ method, path }) => method === 'GET' && path === ROOT, ({ actor, url }) => {
                    const params = url!.searchParams;
                    return this.service.list(actor, params.get('cursor') || '', params.get('policy_tenant_id'),
                        params.get('q') || '', params.get('status') || '', Number(params.get('limit') ?? 50), params.get('sort'));
                }),
                when(({ method, path }) => method === 'POST' && path === ROOT, ({ actor, path, body, requestId }) =>
                    this.service.change(actor, 'POST', path, undefined, body, requestId)),
                when(({ method, path }) => ['PATCH', 'DELETE'].includes(method) && invitePath.test(path), ({ actor, method, path, body, requestId }) =>
                    this.service.change(actor, method as 'PATCH' | 'DELETE', path, invitePath.exec(path)![1], body, requestId)),
                when(() => true, () => requireValue(false, 'not_found', '邀请码操作不存在。', 'missing')),
            ],
        }];
    }
    handle(input: InvitationRequest) {
        return legacyAsync(async () => {
            this.service.authorize(input.actor);
            return runSegments(this.segments, input);
        });
    }
}
