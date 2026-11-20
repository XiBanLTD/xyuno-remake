import { HttpManagementAuthorization } from '../auth/management-authorization.js';
import { transportFailure } from './errors.js';

export class ModelAuthorization {
    private readonly gateway: HttpManagementAuthorization;
    constructor(management: string) {
        this.gateway = new HttpManagementAuthorization(management);
    }
    async authorize(authorization: string | undefined) {
        const result = await this.gateway.bootstrap(authorization!);
        if (result.kind !== 'ok')
            throw transportFailure(result.kind === 'unauthorized' ? 401 : 403, 'permission_denied', '无法验证管理权限。');
        return result.principal;
    }
}
