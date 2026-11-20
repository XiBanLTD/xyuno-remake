import { controlFetch } from '../../runtime/control-request.js';
import type { IdentityGateway, IdentityReply } from '../../business/ports/identity.js';
export class HttpIdentityGateway implements IdentityGateway {
    constructor(private readonly upstream: string) { }
    async identify(credential: string): Promise<IdentityReply> {
        let response;
        try {
            response = await controlFetch(`${this.upstream}/gateway/v1/identity`, { headers: { Authorization: `Bearer ${credential}` }, redirect: 'error' }, 'authorization_unavailable', '认证服务暂时繁忙，正在等待恢复，请勿更换 SK。');
        }
        catch {
            return { kind: 'busy' };
        }
        if (!response.ok) {
            const problem = response.status === 403 ? await response.json().catch(() => null) : null;
            if (problem?.error?.code === 'dealer_plan_expired')
                return { kind: 'expired' };
            if (response.status !== 403)
                await response.body?.cancel();
            return { kind: response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : 'unavailable' };
        }
        return { kind: 'identity', value: await response.json().catch(() => null) };
    }
}
