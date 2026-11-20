import { createHash, randomUUID } from 'node:crypto';
import type { IdentityGateway, IdentityUnitOfWork } from '../ports/identity.js';
export class IdentityFailure extends Error {
    constructor(readonly code: string, message: string, readonly reason: 'unauthorized' | 'forbidden' | 'conflict' | 'unavailable') { super(message); }
}
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export class IdentityService {
    constructor(private readonly unit: IdentityUnitOfWork, private readonly gateway: IdentityGateway) { }
    async authenticate(authorization: string | undefined) {
        const match = /^Bearer ([^\s]{8,1024})$/.exec(authorization || '');
        if (!match)
            throw new IdentityFailure('invalid_api_key', '请输入有效 SK。', 'unauthorized');
        const response = await this.gateway.identify(match[1]);
        if (response.kind === 'busy')
            throw new IdentityFailure('authorization_unavailable', '认证服务暂时繁忙，请稍后重试，无需更换 SK。', 'unavailable');
        if (response.kind === 'expired')
            throw new IdentityFailure('dealer_plan_expired', '当前账号的服务已到期，请联系管理员续期。无需更换 SK。', 'forbidden');
        if (response.kind === 'unavailable')
            throw new IdentityFailure('authorization_unavailable', '认证服务暂时不可用，请稍后重试，无需更换 SK。', 'unavailable');
        if (response.kind === 'unauthorized' || response.kind === 'forbidden')
            throw new IdentityFailure('authorization_failed', '无法验证当前 SK。', response.kind);
        if (response.kind !== 'identity')
            throw new Error('Unexpected identity reply');
        const subject = response.value && typeof response.value === 'object' ? response.value as Record<string, unknown> : {};
        const applicationId = subject.application_id;
        if (typeof applicationId !== 'string' || applicationId.length > 160)
            throw new IdentityFailure('identity_unavailable', '暂时无法确认应用授权，请稍后重试。', 'unavailable');
        const tenant = subject.tenant_id, user = subject.user_id, token = subject.token_id;
        if (typeof tenant !== 'string' || !tenant.length || typeof user !== 'string' || !user.length || typeof token !== 'string' || !token.length)
            throw new IdentityFailure('identity_unavailable', '暂时无法确认账号信息，请稍后重试。', 'unavailable');
        const tokenHash = digest(match[1]);
        const known = await this.unit.repository.findToken(tokenHash);
        const changed = () => new IdentityFailure('token_identity_changed', '当前 SK 的账号归属已变化，请联系管理员核实。', 'conflict');
        if (known && (known.tenant_id !== tenant || known.upstream_user_id !== user))
            throw changed();
        const requireNotDeleted = (account: { product_status?: unknown }) => {
            if (account.product_status === 'deleted')
                throw new IdentityFailure('account_unavailable', '账号已删除，无法登录。', 'forbidden');
        };
        if (known) requireNotDeleted(known);
        if (known && +known.last_seen_at < Date.now() - 300000)
            await this.unit.repository.touchToken(tokenHash);
        const account = known || await this.unit.transaction(async (repository) => {
            await repository.insertAccount(`acc_${randomUUID()}`, tenant, user);
            const row = await repository.findAccount(tenant, user);
            requireNotDeleted(row);
            const bound = await repository.bindToken(tokenHash, row.id, token);
            if (bound !== row.id)
                throw changed();
            return row;
        });
        return { ...account, applicationId, grants: subject.scopes || [], limits: subject.limits || {}, tokenHash, tokenId: token, credential: match[1] };
    }
}
