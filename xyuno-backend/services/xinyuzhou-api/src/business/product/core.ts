import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import type { BinaryLike } from 'node:crypto';
import { fields, requireValue, text } from '../rules.js';
import type { CommittedPinFailure, EnforceOptions, ProductAccount, ProductCoreRepository, ProductCoreUnitOfWork, ProductSafety, PublicSafety, SafetyRow } from '../ports/product-core.js';
const scrypt = (password: BinaryLike, salt: BinaryLike, length: number): Promise<Buffer> => new Promise((resolve, reject) => scryptCallback(password, salt, length, (error, key) => error ? reject(error) : resolve(key)));
const expose = (row: SafetyRow | undefined): PublicSafety => ({ age: row?.age ?? null, youth_enabled: !!row?.youth_enabled || (row?.age != null && row.age < 18), pin_set: !!row?.pin_hash, age_verified: false });
const locked = (): CommittedPinFailure => ({ failure: { kind: 'rate_limited', code: 'pin_locked', message: 'PIN尝试过多，请15分钟后重试。' } });
const wrong = (): CommittedPinFailure => ({ failure: { kind: 'forbidden', code: 'invalid_pin', message: 'PIN不正确。' } });
export class ProductCore {
    constructor(private readonly unit: ProductCoreUnitOfWork, private readonly eventChannel: string) { }
    migrate() { return this.unit.migrate(); }
    async sampleDashboardPresence() {
        try {
            await this.unit.transaction(async (repository) => {
                const [groups, running] = await Promise.all([repository.presenceGroups(), repository.runningTasks()]);
                let totalLogin = 0, totalGuest = 0, totalActive = 0, totalVoice = 0;
                for (const row of groups) {
                    totalLogin += Number(row.logged_in_count || 0);
                    totalGuest += Number(row.guest_count || 0);
                    totalActive += Number(row.active_sessions || 0);
                    totalVoice += Number(row.voice_playing || 0);
                    await repository.snapshotTenant(`online_${randomUUID()}`, row, running);
                }
                await repository.snapshotTotal(`online_${randomUUID()}`, totalLogin, totalGuest, totalActive, running, totalVoice);
            });
        }
        catch { /* Sampling is best effort; preserve the original failure behavior. */ }
    }
    async readEvents(account: ProductAccount, after: string | number) { await this.enforce(account); return this.unit.repository.events(account.id, after); }
    async account(repository: ProductCoreRepository, accountId: unknown) { const row = await repository.account(text(accountId, 'account_id', 120, true)); requireValue(row, 'not_found', '内容不存在或无权访问。', 'missing'); return row; }
    async event(repository: ProductCoreRepository, accountId: string, kind: string, resourceId: string, payload: unknown = {}) {
        await repository.lockEventOrder();
        const seq = await repository.appendEvent(accountId, kind, resourceId, JSON.stringify(payload));
        await repository.notify(this.eventChannel, accountId);
        return seq;
    }
    blocked(repository: ProductCoreRepository, first: string, second: string) { return repository.blocked(first, second); }
    async allowContact(repository: ProductCoreRepository, accountId: string, targetId: string) {
        requireValue(accountId !== targetId, 'invalid_target', '不能对自己执行此操作。');
        await this.account(repository, targetId);
        await repository.lockContactPair('social-pair:' + [accountId, targetId].sort().join(':'));
        requireValue(!(await repository.blocked(accountId, targetId)), 'contact_unavailable', '当前不能与该用户互动。', 'forbidden');
    }
    async publication(repository: ProductCoreRepository, account: ProductAccount, publicationId: unknown, { safety, metadataOnly = false }: {
        safety?: ProductSafety;
        metadataOnly?: boolean;
    } = {}) {
        const row = await repository.publication(publicationId, account.id, metadataOnly);
        requireValue(row, 'not_found', '内容不存在或无权访问。', 'missing');
        requireValue(!(await repository.blocked(account.id, row.account_id)), 'not_found', '作品不可见。', 'missing');
        safety ||= await this.enforce(account, { kind: 'read' }, repository);
        requireValue(!safety.youth_enabled || (row.age_rating === 'general' && row.kind === 'character' && row.moderation_status === 'approved'), 'youth_restricted', '青少年模式只开放审核通过的适龄角色。', 'forbidden');
        return row;
    }
    async target(repository: ProductCoreRepository, account: ProductAccount, type: string, targetId: string) {
        if (type === 'publication')
            return this.publication(repository, account, targetId);
        const row = await repository.post(targetId);
        requireValue(row, 'not_found', '内容不存在或无权访问。', 'missing');
        requireValue(!(await repository.blocked(account.id, row.account_id)), 'not_found', '动态不可见。', 'missing');
        if (row.visibility === 'friends' && row.account_id !== account.id)
            requireValue(await repository.friends(account.id, row.account_id), 'not_found', '动态不可见。', 'missing');
        return row;
    }
    async enforce(account: ProductAccount, { kind = 'read', work, safety }: EnforceOptions = {}, repository = this.unit.repository): Promise<ProductSafety> {
        const row = safety ? { product_status: safety.active ? 'active' : 'suspended', youth_enabled: safety.youth_enabled, age: undefined } : await repository.access(account.id);
        requireValue(row, 'not_found', '内容不存在或无权访问。', 'missing');
        if (kind !== 'support')
            requireValue(row.product_status === 'active', 'account_unavailable', '账号已被停用，请联系客服。', 'forbidden');
        const youth = row.youth_enabled || (row.age != null && row.age < 18);
        if (youth) {
            requireValue(!['commerce', 'social', 'publish', 'story'].includes(kind), 'youth_restricted', '青少年模式暂不开放社交、消费、故事或公开发布。', 'forbidden');
            const tags = [...(work?.content?.tags || []), ...(work?.content?.categories || [])];
            requireValue(!tags.some(value => /成年|成人|18\+/.test(value as string)), 'youth_restricted', '青少年模式不可访问该内容。', 'forbidden');
        }
        return { active: row.product_status === 'active', youth_enabled: youth };
    }
    async safety(repository: ProductCoreRepository, account: ProductAccount, readOnly: boolean, body: unknown): Promise<PublicSafety | CommittedPinFailure> {
        const old = await repository.lockSafety(account.id);
        if (readOnly)
            return expose(old);
        fields(body, ['age', 'youth_enabled', 'pin', 'current_pin']);
        if ('age' in body)
            requireValue(typeof body.age === 'number' && Number.isSafeInteger(body.age) && body.age > 0 && body.age <= 120, 'invalid_amount', 'age必须为1至120的整数。');
        if ('youth_enabled' in body)
            requireValue(typeof body.youth_enabled === 'boolean', 'invalid_field', 'youth_enabled必须为布尔值。');
        // RegExp and scrypt retain their original runtime coercion/error behavior.
        if ('pin' in body)
            requireValue(/^\d{6}$/.test(body.pin as string), 'invalid_pin', 'PIN必须是6位数字。');
        const changing = ('age' in body && body.age !== old?.age) || ('youth_enabled' in body && body.youth_enabled !== old?.youth_enabled) || 'pin' in body;
        if (old?.pin_hash && changing) {
            if (old.locked_until && new Date(old.locked_until) > new Date())
                return locked();
            const [salt, hash] = old.pin_hash.split(':');
            const actual = await scrypt(String(body.current_pin || '').slice(0, 20), salt, 32);
            if (!/^\d{6}$/.test((body.current_pin || '') as string) || !timingSafeEqual(actual, Buffer.from(hash, 'hex'))) {
                await repository.failedPin(account.id);
                return wrong();
            }
        }
        const age = body.age ?? old?.age ?? null;
        const youth = age != null && (age as number) < 18 ? true : (body.youth_enabled ?? old?.youth_enabled ?? false);
        let pinHash = old?.pin_hash || null;
        if ('pin' in body) {
            const salt = randomBytes(16).toString('hex');
            pinHash = salt + ':' + (await scrypt(body.pin as string, salt, 32)).toString('hex');
        }
        requireValue(!youth || pinHash, 'pin_required', '启用青少年模式需要先设置6位PIN。');
        return expose(await repository.saveSafety(account.id, age, youth, pinHash));
    }
    async verifyPin(repository: ProductCoreRepository, account: ProductAccount, supplied: unknown): Promise<CommittedPinFailure | null> {
        const old = await repository.lockSafety(account.id);
        if (!old?.pin_hash)
            return null;
        if (old.locked_until && new Date(old.locked_until) > new Date())
            return locked();
        const [salt, hash] = old.pin_hash.split(':');
        const actual = await scrypt(String(supplied || '').slice(0, 20), salt, 32);
        if (!/^\d{6}$/.test((supplied || '') as string) || !timingSafeEqual(actual, Buffer.from(hash, 'hex'))) {
            await repository.failedPin(account.id);
            return wrong();
        }
        await repository.resetPinAttempts(account.id);
        return null;
    }
}
