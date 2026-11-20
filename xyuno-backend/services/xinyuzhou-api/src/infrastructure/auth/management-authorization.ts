import type { ManagementAuthorization } from '../../business/auth/admin-authorization.js';
import { BusinessError } from '../../business/rules.js';
export class HttpManagementAuthorization implements ManagementAuthorization {
    constructor(private readonly management: string) { }
    async bootstrap(authorization: string) {
        let response;
        try {
            response = await fetch(this.management.replace(/\/$/, '') + '/api/bootstrap', { headers: { Authorization: authorization }, redirect: 'error', signal: AbortSignal.timeout(10000) });
        }
        catch {
            throw new BusinessError('unavailable', 'management_unavailable', '管理授权服务暂不可用。');
        }
        if (!response.ok) {
            await response.body?.cancel();
            if (response.status !== 401 && response.status !== 403)
                throw new BusinessError('unavailable', 'management_unavailable', '管理授权服务暂不可用。');
            return { kind: response.status === 401 ? 'unauthorized' as const : 'forbidden' as const };
        }
        return { kind: 'ok' as const, principal: (await response.json()).principal as unknown };
    }
    async access(authorization: string | undefined, appId: string) {
        let response, access;
        try {
            response = await fetch(this.management.replace(/\/$/, '') + '/api/access?' + new URLSearchParams({ application_id: appId }), { headers: { Authorization: authorization as string }, redirect: 'error', signal: AbortSignal.timeout(10000) });
            if (response.ok)
                access = await response.json();
            else
                await response.body?.cancel();
        }
        catch {
            throw new BusinessError('unavailable', 'management_unavailable', '管理授权服务暂不可用。');
        }
        if (!response.ok)
            return { kind: response.status === 401 ? 'unauthorized' as const : response.status === 403 ? 'forbidden' as const : 'unavailable' as const };
        return { kind: 'ok' as const, applications: access?.applications as unknown };
    }
}
