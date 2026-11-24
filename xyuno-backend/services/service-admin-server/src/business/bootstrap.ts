import type { BootstrapConfiguration, BootstrapRepository, ManagementCredentials, Principal } from '../ports/bootstrap.js';
import { ManagementFailure } from './errors.js';
export class BootstrapService {
    private readonly creditGrantOperators: ReadonlySet<string>;
    constructor(private readonly repository: BootstrapRepository, private readonly credentials: ManagementCredentials, private readonly configuration: BootstrapConfiguration, private readonly nowSeconds: () => number = () => Math.floor(Date.now() / 1000), private readonly session?: (authorization:string)=>Promise<Principal>) {
        const ids = configuration.creditGrantOperatorIds;
        if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim())))
            throw new Error('bootstrap.creditGrantOperatorIds must be a list of management account IDs');
        this.creditGrantOperators = new Set(ids);
    }
    isServiceAuthorization(authorization: string) { return this.credentials.matchesRootAuthorization(authorization); }
    async authenticate(authorization: string): Promise<Principal> {
        if (this.credentials.matchesRootAuthorization(authorization))
            return { id: 'root', name: '超级管理员', role: 'superadmin' };
        const key = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
        if (key.startsWith('ams-') && this.session) return this.session(authorization);
        const length = [...key].length;
        if (!(key.startsWith('mk-') || key.startsWith('sk-')) || length < 40 || length > 256)
            throw new ManagementFailure('unauthorized', '请输入有效的控制台管理口令。设备 SK 不能登录控制台。');
        const principal = await this.repository.findActiveManagementPrincipal(this.credentials.digest(key), this.nowSeconds());
        if (!principal)
            throw new ManagementFailure('unauthorized', '管理口令无效或已停用；设备 SK 仅用于 API/WS。');
        return principal;
    }
    async read(actor: Principal) {
        let count = this.configuration.configuredSnCount;
        if (actor.role !== 'superadmin') {
            const rows = await this.repository.listDealerApplications(actor.id);
            // The old Access.rows decodes every config before computing distinct SNs.
            // Keep malformed persisted JSON visible as the same request failure.
            for (const row of rows) {
                try {
                    JSON.parse(row.config);
                }
                catch {
                    throw new ManagementFailure('invalid', '请求格式不正确。');
                }
            }
            count = new Set(rows.map(row => row.sn)).size;
        }
        return { settings: actor.role === 'superadmin' ? this.configuration.settings : {}, voices: this.configuration.voices,
            client_url: this.configuration.clientUrl, prompt_variable: this.configuration.promptVariable,
            principal: { id: actor.id, name: actor.name, role: actor.role,
                ...(this.creditGrantOperators.has(actor.id) ? {permissions:['product.account.credit.grant']} : {}) }, sn_count: count, credential_source: '仅服务端读取 keys / keyready' };
    }
}
