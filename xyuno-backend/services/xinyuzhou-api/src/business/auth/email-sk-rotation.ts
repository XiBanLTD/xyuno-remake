import type { EmailCredential, EmailKeyRotator, EmailRepository, EmailUnit } from '../ports/email.js';
import { BusinessError, requireValue } from '../rules.js';
import { digest } from './identity.js';

export class EmailSkRotation {
    constructor(private readonly unit: EmailUnit, private readonly credential: EmailCredential,
        private readonly appId: string, private readonly rotate: EmailKeyRotator | null) { }

    async execute(accountId: string, sessionDigest: string, operationId: string) {
        requireValue(typeof operationId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(operationId),
            'invalid_operation_id', '请提供有效的操作编号。');
        requireValue(this.rotate, 'sk_rotation_unavailable', '暂时无法更新设备密钥。', 'unavailable');
        await this.unit.transaction(async db => {
            const binding = await db.rotationBinding(accountId);
            requireValue(binding?.product_status === 'active' && binding.credential && binding.allocation_subject && binding.upstream_user_id,
                'sk_rotation_forbidden', '当前账号没有可更新的设备密钥。', 'forbidden');
            requireValue(await db.rotationSession(accountId, sessionDigest), 'session_expired', '登录已过期，请重新登录。', 'unauthorized');
            if (await db.rotation(accountId, operationId)) return;
            requireValue(!await db.skIntent(accountId), 'sk_rotation_pending', '管理员有待核实的密钥操作。', 'conflict');
            requireValue(!await db.rotation(accountId), 'sk_rotation_pending', '已有密钥更新正在处理，请使用原操作编号重试或重新登录。', 'conflict');
            const oldKey = await db.rotationToken(accountId, digest(this.credential.open(binding.credential)));
            requireValue(oldKey, 'sk_binding_changed', '密钥归属已变化，请联系管理员核实。', 'conflict');
            await db.startRotation(accountId, operationId, oldKey);
        });
        await this.unit.transaction(db => this.complete(db, accountId, operationId));
        return { rotated: true, reauthentication_required: true };
    }

    // Used after password verification if the platform committed but Client lost its reply.
    async recover(db: EmailRepository, accountId: string) {
        const intent = await db.rotation(accountId);
        if (!intent) return;
        try {
            return await this.complete(db, accountId, intent.operation_id);
        } catch (error) {
            // A previous platform may not support rotation yet. The normal login
            // path verifies the stored key at the gateway before issuing a session.
            if (error instanceof BusinessError && error.code === 'sk_rotation_binding_unavailable') return;
            throw error;
        }
    }

    private async complete(db: EmailRepository, accountId: string, operationId: string) {
        const binding = await db.rotationBinding(accountId);
        requireValue(binding?.product_status === 'active' && binding.allocation_subject && binding.upstream_user_id && binding.credential,
            'sk_rotation_forbidden', '当前账号没有可更新的设备密钥。', 'forbidden');
        const intent = await db.rotation(accountId, operationId);
        requireValue(intent, 'sk_rotation_missing', '未找到密钥更新记录。', 'missing');
        if (intent.completed_at) return binding.credential;
        requireValue(this.rotate, 'sk_rotation_unavailable', '暂时无法确认密钥更新。', 'unavailable');
        const managedApp=await db.skApp(accountId);
        const result = await this.rotate({ ...(managedApp ? {app_id:managedApp} : {}), subject: binding.allocation_subject, tenant_id: binding.tenant_id,
            device_id: binding.upstream_user_id, key_id: intent.old_key_id, operation_id: intent.operation_id });
        requireValue(result.app_id === (managedApp ?? this.appId) && result.tenant_id === binding.tenant_id && result.device_id === binding.upstream_user_id &&
            result.key_id !== intent.old_key_id && /^sk-[0-9a-f]+\.[0-9a-f]+$/.test(result.issued_sk) &&
            result.issued_sk.split('.')[0] === 'sk-' + result.key_id, 'sk_rotation_identity_mismatch', '无法确认新密钥归属。', 'conflict');
        const { rows: [token] } = await db.bindToken([digest(result.issued_sk), accountId, result.key_id]);
        requireValue(token?.account_id === accountId, 'sk_rotation_identity_mismatch', '无法确认新密钥归属。', 'conflict');
        const sealed = this.credential.seal(result.issued_sk);
        await db.finishRotation(accountId, operationId, sealed);
        return sealed;
    }
}
