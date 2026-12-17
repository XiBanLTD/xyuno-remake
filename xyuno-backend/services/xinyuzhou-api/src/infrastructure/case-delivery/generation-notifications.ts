import {generationNotificationsPath, type GenerationNotificationExchange, type GenerationResultNotice} from '../../shared/generation-notifications.js';
import {BusinessError} from '../../shared/errors.js';
import type {CasePeer} from './http.js';

export function generationNotificationsPeer(peer: CasePeer): GenerationNotificationExchange {
    const url = new URL(generationNotificationsPath, peer.origin);
    return async (tenant, node, request) => {
        try {
            const response = await fetch(url, {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(peer.timeoutMs ?? 5000),
                headers: {Authorization: 'Bearer '+peer.token, 'Content-Type': 'application/json'},
                body: JSON.stringify({tenant_id: tenant, node_id: node, request}),
            });
            const reply = await response.json() as {code?: string; data?: {items?: GenerationResultNotice[]}};
            if (response.ok && reply.code==='ok' && Array.isArray(reply.data?.items)) return {items: reply.data.items};
        } catch {
            // A receipt may already be recorded. Repeating the same exchange is safe.
        }
        throw new BusinessError(503, 'notification_unavailable', '审核通知暂未确认，请按原审核 ID 查询或重试通知。');
    };
}
