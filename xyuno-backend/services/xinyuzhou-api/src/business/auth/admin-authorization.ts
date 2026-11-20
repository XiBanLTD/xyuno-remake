import { BusinessError, requireValue } from '../rules.js';
export interface AdminPrincipal extends Record<string, unknown> {
    id: string;
    role: string;
    tenant_id: string | null;
    registration_app_id?: string;
}
export interface ManagementAuthorization {
    bootstrap(authorization: string): Promise<{
        kind: 'ok';
        principal: unknown;
    } | {
        kind: 'unauthorized' | 'forbidden';
    }>;
    access(authorization: string | undefined, appId: string): Promise<{
        kind: 'ok';
        applications: unknown;
    } | {
        kind: 'unauthorized' | 'forbidden' | 'unavailable';
    }>;
}
export class AdminAuthorization {
    constructor(private readonly gateway: ManagementAuthorization) { }
    async administrator(authorization: string | undefined) {
        requireValue(/^Bearer [^\s]{8,1024}$/.test(authorization || ''), 'unauthorized', '请输入管理令牌。', 'unauthorized');
        const response = await this.gateway.bootstrap(authorization!);
        if (response.kind !== 'ok')
            throw new BusinessError(response.kind, 'permission_denied', '管理身份验证失败。');
        const actor = response.principal as Record<string, unknown> | null | undefined;
        requireValue(actor && typeof actor.id === 'string' && ['superadmin', 'dealer', 'admin'].includes(actor.role as string), 'permission_denied', '没有运营管理权限。', 'forbidden');
        return { ...actor, tenant_id: actor.role === 'superadmin' ? null : actor.tenant_id || actor.id } as AdminPrincipal;
    }
    async registration(authorization: string | undefined, actor: AdminPrincipal, appId: string) {
        if (actor.role === 'superadmin')
            return actor;
        requireValue(['dealer', 'admin'].includes(actor.role), 'permission_denied', '没有邀请码管理权限。', 'forbidden');
        const response = await this.gateway.access(authorization, appId);
        if (response.kind !== 'ok') {
            if (response.kind === 'unauthorized')
                throw new BusinessError('unauthorized', 'unauthorized', '管理身份已失效，请重新登录。');
            if (response.kind === 'forbidden')
                throw new BusinessError('forbidden', 'permission_denied', '当前管理身份无权查看应用权限。');
            throw new BusinessError('unavailable', 'management_unavailable', '管理授权服务暂不可用，请稍后刷新。');
        }
        requireValue(Array.isArray(response.applications), 'management_unavailable', '管理授权服务返回异常，请稍后重试。', 'unavailable');
        const owned = response.applications.some(app => app.id === appId && app.dealer_id === actor.tenant_id && (app.disabled === 0 || app.disabled === false) && !app.deleted_at);
        requireValue(owned, 'permission_denied', '仅超级管理员或注册应用所属代理商可管理内测邀请码。', 'forbidden');
        return { ...actor, registration_app_id: appId };
    }
}
