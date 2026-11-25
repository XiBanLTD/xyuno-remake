import { BusinessError } from '../errors.js';
import { forwardAdmin, type AdminPeer } from '../review-http.js';
import { UserDataGone, type UserDataReader } from '../../business/ingest/user-sync.js';
/** Provisional source of a user's full data: the Client's account detail. Change this one path when the Client ships its dedicated endpoint. */
export const userDataPath = (accountId: string) => '/admin/v1/product/accounts/' + encodeURIComponent(accountId);
// The sync acts as the platform, not as an operator; the Client checks the delegated identity like any other.
const systemActor = { id: 'system:user-sync', role: 'superadmin', tenant_id: null } as const;
export function clientUserData(peer: AdminPeer | undefined): UserDataReader {
    return {
        async read(accountId) {
            if (!peer) throw new BusinessError(503, 'admin_service_unavailable', '运营服务尚未配置。');
            const path = userDataPath(accountId);
            let data: unknown;
            try {
                data = await forwardAdmin(peer, { actor: systemActor, method: 'GET', path, url: new URL(path, 'http://sync.invalid'), body: {}, requestId: undefined });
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
