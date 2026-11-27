import type { AccountDiscoveryReader, DiscoveredAccount } from '../../business/ingest/account-discovery.js';
import { BusinessError } from '../errors.js';
import { forwardAdmin, type AdminPeer } from '../review-http.js';
import { UserDataGone, type UserDataReader } from '../../business/ingest/user-sync.js';
/** Provisional source of a user's full data: the Client's account detail. Change this one path when the Client ships its dedicated endpoint. */
export const userDataPath = (accountId: string) => '/admin/v1/product/accounts/' + encodeURIComponent(accountId);
// The sync acts as the platform, not as an operator; the Client checks the delegated identity like any other.
const systemActor = { id: 'system:user-sync', role: 'superadmin', tenant_id: null } as const;
export function clientUserData(peer: AdminPeer | undefined): UserDataReader & AccountDiscoveryReader {
    return {
        async list(cursor) {
            const path = '/admin/v1/product/accounts';
            const url = new URL(path, 'http://sync.invalid');
            url.searchParams.set('limit','100');
            if (cursor) url.searchParams.set('cursor',cursor);
            const data = await forwardAdmin(peer, { actor: systemActor, method: 'GET', path, url, body: {}, requestId: undefined });
            if (!data || !Array.isArray(data.items) || data.items.length>100 || !data.items.every((row: unknown) => {
                if (!row || typeof row!=='object') return false;
                const account = row as Record<string,unknown>;
                return typeof account.id==='string' && /^[\w.:@-]{1,160}$/.test(account.id) && Number.isSafeInteger(account.revision) && typeof account.tenant_id==='string' && typeof account.product_status==='string';
            }) || !(data.next_cursor === null || typeof data.next_cursor==='string')) throw new Error('Client 返回的账号分页无效');
            return {items:data.items as DiscoveredAccount[], next_cursor:data.next_cursor as string|null};
        },
        async read(accountId, before?: string) {
            if (!peer) throw new BusinessError(503, 'admin_service_unavailable', '运营服务尚未配置。');
            const path = userDataPath(accountId);
            const url = new URL(path, 'http://sync.invalid');
            if (before) url.searchParams.set('before', before);
            let data: unknown;
            try {
                data = await forwardAdmin(peer, { actor: systemActor, method: 'GET', path, url, body: {}, requestId: undefined });
            } catch (error) {
                if (error instanceof BusinessError && error.status === 404) throw new UserDataGone();
                throw error;
            }
            if (!data || typeof data !== 'object' || Array.isArray(data) || (data as { id?: unknown }).id !== accountId)
                throw new Error('Client 返回的账号数据与请求不一致');
            return data as Record<string, unknown>;
        },
    };
}
