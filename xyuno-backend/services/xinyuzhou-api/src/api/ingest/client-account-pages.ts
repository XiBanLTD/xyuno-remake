import { BusinessError } from '../errors.js';
import { forwardAdmin, type AdminPeer } from '../review-http.js';
import type { ClientAccountPages } from '../../business/ingest/user-import.js';
// The import acts as the platform, like the background sync, and sees every tenant.
const systemActor = { id: 'system:user-import', role: 'superadmin', tenant_id: null } as const;
/** Pages through the Client's own account list. */
export function clientAccountPages(peer: AdminPeer): ClientAccountPages {
    return {
        async page(cursor) {
            const path = '/admin/v1/product/accounts', url = new URL(path, 'http://import.invalid');
            url.searchParams.set('limit', '100');
            if (cursor) url.searchParams.set('cursor', cursor);
            const data = await forwardAdmin(peer, { actor: systemActor, method: 'GET', path, url, body: {}, requestId: undefined });
            if (!data || !Array.isArray(data.items) || !(data.next_cursor === null || typeof data.next_cursor === 'string'))
                throw new BusinessError(502, 'invalid_admin_response', 'Client 账号列表响应异常。');
            return { items: data.items, next_cursor: data.next_cursor };
        },
    };
}
