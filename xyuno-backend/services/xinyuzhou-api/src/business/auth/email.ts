import type { ManagedAccountSk } from './managed-account-sk.js';
import type { EmailSkRotation } from './email-sk-rotation.js';
import { emailLockKey, loginEmail } from './email-address.js';
import type { EmailUnit, EmailRepository, EmailAccount, EmailCredential, EmailPolicy, EmailMailer, EmailProvisioner, VerifyLoginDevice, RegistrationEffects } from '../ports/email.js';
import { claimXiaohongshu, unavailableAccount } from './beta-account.js';
import { createHmac, randomInt, randomBytes, randomUUID, timingSafeEqual, scrypt } from 'node:crypto';
import { BusinessError, fields, requireValue, text } from '../rules.js';
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
import { digest } from './identity.js';
import { xiaohongshuError, normalizeXiaohongshu } from '@xinyuzhou/contracts/beta-account';
const derive = (value: string, salt: string, length: number, options: typeof KDF) => new Promise<Buffer>((resolve, reject) => scrypt(value, salt, length, options, (error, result) => error ? reject(error) : resolve(result)));
const KDF = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DUMMY = 'scrypt1$' + '00'.repeat(16) + '$' + '00'.repeat(32);
const CODE_LIFE = 300000, COOLDOWN = 60000, ATTEMPTS = 3;
const mailRequest = (sent: unknown) => typeof sent === 'object' && sent !== null && 'requestId' in sent && typeof sent.requestId === 'string' ? sent.requestId : undefined;
export function normalizeEmail(value: unknown) {
    requireValue(typeof value === 'string' && value.length <= 254, 'invalid_email', '请输入正确的 QQ 邮箱。');
    const email = value.trim().toLowerCase();
    requireValue(/^[a-z0-9][a-z0-9._-]{0,63}@qq\.com$/.test(email), 'invalid_email', '目前仅支持 QQ 邮箱注册。');
    return email;
}
function passwordValue(value: unknown) {
    requireValue(typeof value === 'string' && value.length >= 8 && value.length <= 128 && !value.includes('\0'), 'invalid_password', '密码需要 8–128 位。');
    return value; // Never trim passwords.
}
export async function passwordHash(value: unknown) {
    const salt = randomBytes(16).toString('hex');
    const hash = await derive(passwordValue(value), salt, 32, KDF);
    return `scrypt1$${salt}$${hash.toString('hex')}`;
}
export async function passwordMatches(value: string, stored = DUMMY) {
    const match = /^scrypt1\$([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(stored);
    if (!match)
        return false;
    const hash = await derive(value, match[1], 32, KDF);
    return timingSafeEqual(hash, Buffer.from(match[2], 'hex'));
}
const invalidCode = () => new BusinessError('invalid', 'invalid_code', '验证码无效、已使用或已过期，请重新获取。');
const limited = (seconds: number, message = '操作过于频繁。') => new BusinessError('rate_limited', 'auth_rate_limited', `${message}请在 ${Math.max(1, Math.ceil(seconds / 60))} 分钟后重试。`, { retry_after: Math.max(1, seconds) });
export class EmailAuth {
    constructor(private readonly unit: EmailUnit, private readonly credential: EmailCredential, readonly config: EmailPolicy, private readonly mail: EmailMailer | null, private readonly provision: EmailProvisioner | null, private readonly now: () => number = Date.now, private readonly rotation?: EmailSkRotation, private readonly verifyLoginDevice?: VerifyLoginDevice, private readonly managedSk?: ManagedAccountSk, private readonly effects?: RegistrationEffects) { }
    key(...parts: unknown[]) { return createHmac('sha256', this.credential.token).update(JSON.stringify(parts)).digest('hex'); }
    capabilities() {
        return { email: true, registration: !this.config.loginOnly, invitation_required: false, registration_identity_required: true, password_reset: !this.config.loginOnly, code_digits: 4, reset_code_digits: 6,
            cooldown_seconds: COOLDOWN / 1000, code_expires_seconds: CODE_LIFE / 1000, code_attempts: ATTEMPTS };
    }
    async collect() {
        await this.unit.repository.collectLimits([]);
        await this.unit.repository.collectChallenges([]);
    }
    async lock(c: EmailRepository, email: string) {
        await c.lockEmail([emailLockKey(email)]);
    }
    async activeSession(c: EmailRepository, row: EmailAccount, appealOnly = false) {
        // Serialize with suspension/deactivation, without removing the identity
        // tombstone that prevents an old SK from creating a fresh account.
        const { rows: [account] } = await c.accountStatus([row.account_id]);
        if (appealOnly) {
            requireValue(account?.product_status === 'suspended', 'appeal_unavailable', '仅停用账号可从此入口提交申诉。', 'forbidden');
            return { value: { ...this.session(row), support_only: true } };
        }
        if (account?.product_status !== 'active')
            return { error: unavailableAccount(account) };
        return { value: this.session(row) };
    }
    async limits(c: EmailRepository, entries: [
        string,
        string,
        number,
        number
    ][], now: number) {
        // IP first, global last. An already-blocked sender must not drain the
        // global mail budget or create unlimited per-email counter rows.
        const rank = (name: string) => name.endsWith('-ip') ? 0 : name.endsWith('-global') ? 2 : 1;
        for (const [name, subject, maximum, seconds] of [...entries].sort((a, b) => rank(a[0]) - rank(b[0]) || (a[0] + a[1]).localeCompare(b[0] + b[1]))) {
            const { rows: [row] } = await c.consumeLimit([this.key('limit', name, subject), new Date(now + seconds * 1000), new Date(now)]);
            if (row.hits > maximum)
                return limited(Math.ceil((+row.until_at - now) / 1000), name === 'send-ip' ? '此 IP 每小时最多发送 20 次验证码，已达到上限。' : undefined);
        }
        return null;
    }
    async code(email: string, ip: string) {
        requireValue(!this.config.loginOnly, 'registration_disabled', '此环境仅支持已有账号登录。', 'forbidden');
        const now = this.now(), emailKey = this.key('email', email), generation = randomUUID();
        const code = String(randomInt(0, 10000)).padStart(4, '0');
        const reservation = await this.unit.transaction(async (c) => {
            await this.lock(c, email);
            const { rows: [previous] } = await c.challengeResend([emailKey]);
            if (previous && +previous.resend_at > now)
                return { error: limited(Math.ceil((+previous.resend_at - now) / 1000)) };
            const error = await this.limits(c, [['send-email', email, 10, 86400], ['send-ip', ip, 20, 3600], ['send-global', '', 200, 86400]], now);
            if (error)
                return { error };
            // Existing addresses follow the same send path to avoid status/timing
            // enumeration. Register never replaces their password or identity.
            await c.reserveChallenge([emailKey, generation, this.key('code', email, generation, code), new Date(now), new Date(now + CODE_LIFE), new Date(now + COOLDOWN)]);
            return {};
        });
        if (reservation.error)
            throw reservation.error; // Counters must commit even for denied attempts.
        try {
            const sent = await this.mail!({ email, code, purpose: 'register' });
            await this.unit.repository.markSent([emailKey, generation, 'sent']);
            await this.unit.repository.recordAttempt({ emailKey, purpose: 'register', generation, issued: new Date(now), state: 'accepted', requestId: mailRequest(sent) });
        }
        catch {
            await this.unit.repository.markFailed([emailKey, generation]);
            await this.unit.repository.recordAttempt({ emailKey, purpose: 'register', generation, issued: new Date(now), state: 'failed', error: 'send_failed' });
            throw new BusinessError('unavailable', 'email_unavailable', '验证邮件暂时无法确认发送，请稍后重新获取。', { retry_after: 60 });
        }
        return { accepted: true, retry_after: Math.max(0, Math.ceil((now + COOLDOWN - this.now()) / 1000)),
            expires_in: Math.max(0, Math.ceil((now + CODE_LIFE - this.now()) / 1000)),
            message: '若该邮箱可注册，验证码邮件将会送达，请同时检查垃圾箱。' };
    }
    /**
     * A 6-digit code to reset a password. Only an account in use gets a mail; the answer is the same for every address, so it does not say
     * which are registered. The code lives under its own key: a registration code never resets a password, and the other way round.
     */
    async resetCode(email: string, ip: string) {
        requireValue(!this.config.loginOnly, 'registration_disabled', '此环境仅支持已有账号登录。', 'forbidden');
        const now = this.now(), emailKey = this.key('reset-email', email), generation = randomUUID();
        const code = String(randomInt(0, 1000000)).padStart(6, '0');
        const reservation = await this.unit.transaction(async (c) => {
            await this.lock(c, email);
            const { rows: [previous] } = await c.challengeResend([emailKey]);
            if (previous && +previous.resend_at > now)
                return { error: limited(Math.ceil((+previous.resend_at - now) / 1000)) };
            const error = await this.limits(c, [['reset-send-email', email, 10, 86400], ['send-ip', ip, 20, 3600], ['send-global', '', 200, 86400]], now);
            if (error)
                return { error };
            const { rows: [row] } = await c.findEmail([email]);
            const deliverable = row ? (await c.accountStatus([row.account_id])).rows[0]?.product_status === 'active' : false;
            await c.reserveChallenge([emailKey, generation, this.key('reset-code', email, generation, code), new Date(now), new Date(now + CODE_LIFE), new Date(now + COOLDOWN)]);
            return { deliverable };
        });
        if (reservation.error)
            throw reservation.error; // Counters must commit even for denied attempts.
        if (reservation.deliverable) {
            try {
                const sent = await this.mail!({ email, code, purpose: 'reset' });
                await this.unit.repository.markSent([emailKey, generation, 'sent']);
                await this.unit.repository.recordAttempt({ emailKey, purpose: 'reset', generation, issued: new Date(now), state: 'accepted', requestId: mailRequest(sent) });
            }
            catch {
                await this.unit.repository.markFailed([emailKey, generation]);
                await this.unit.repository.recordAttempt({ emailKey, purpose: 'reset', generation, issued: new Date(now), state: 'failed', error: 'send_failed' });
                throw new BusinessError('unavailable', 'email_unavailable', '验证邮件暂时无法确认发送，请稍后重新获取。', { retry_after: 60 });
            }
        }
        return { accepted: true, retry_after: Math.max(0, Math.ceil((now + COOLDOWN - this.now()) / 1000)),
            expires_in: Math.max(0, Math.ceil((now + CODE_LIFE - this.now()) / 1000)),
            message: '若该邮箱已注册，验证码邮件将会送达，请同时检查垃圾箱。' };
    }
    /** A new password for an account in use. The account and its data stay; every browser session of it ends. */
    async resetPassword(body: unknown, ip: string) {
        requireValue(!this.config.loginOnly, 'registration_disabled', '此环境仅支持已有账号登录。', 'forbidden');
        fields(body, ['email', 'code', 'password']);
        const email = normalizeEmail(body.email), password = passwordValue(body.password);
        requireValue(typeof body.code === 'string' && /^\d{6}$/.test(body.code), 'invalid_code', '请输入 6 位数字验证码。');
        const now = this.now();
        const limit = await this.unit.transaction(c => this.limits(c, [['reset-ip', ip, 30, 900]], now));
        if (limit)
            throw limit;
        const result = await this.unit.transaction(async (c) => {
            await this.lock(c, email);
            const throttled = await this.limits(c, [['reset-email', email, 10, 900]], now);
            if (throttled)
                return { error: throttled };
            const emailKey = this.key('reset-email', email);
            const { rows: [challenge] } = await c.lockChallenge([emailKey]);
            if (!challenge || challenge.state !== 'sent' || +challenge.expires_at <= now || challenge.attempts >= ATTEMPTS)
                return { error: invalidCode() };
            const expected = this.key('reset-code', email, challenge.generation, body.code);
            if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(challenge.digest, 'hex'))) {
                await c.recordBadCode([emailKey]);
                return { error: invalidCode() };
            }
            const { rows: [row] } = await c.findEmail([email]);
            if (!row || (await c.accountStatus([row.account_id])).rows[0]?.product_status !== 'active')
                return { error: invalidCode() };
            await c.updatePassword(email, await passwordHash(password));
            await c.consumeChallenge([emailKey]);
            await c.revokeSessions(row.account_id);
            return { value: { reset: true } };
        });
        if (result.error)
            throw result.error;
        return result.value;
    }
    async register(body: unknown, ip: string) {
        requireValue(!this.config.loginOnly, 'registration_disabled', '此环境仅支持已有账号登录。', 'forbidden');
        fields(body, ['email', 'code', 'password', 'invitation', 'xiaohongshu_id', 'consent', 'friend_code']);
        requireValue(body.friend_code === undefined || (typeof body.friend_code === 'string' && /^[A-Za-z0-9]{4,64}$/.test(body.friend_code.trim())), 'invalid_friend_code', '好友码无效，请核对后重试。');
        const friendCode = typeof body.friend_code === 'string' ? body.friend_code.trim().toLowerCase() : undefined;
        const email = normalizeEmail(body.email), password = passwordValue(body.password);
        requireValue(typeof body.code === 'string' && /^\d{4}$/.test(body.code), 'invalid_code', '请输入 4 位数字验证码。');
        requireValue((body.consent as {
            terms?: unknown;
            privacy?: unknown;
            adult?: unknown;
            version?: unknown;
        } | null | undefined)?.terms === true && (body.consent as {
            terms?: unknown;
            privacy?: unknown;
            adult?: unknown;
            version?: unknown;
        } | null | undefined)?.privacy === true && (body.consent as {
            terms?: unknown;
            privacy?: unknown;
            adult?: unknown;
            version?: unknown;
        } | null | undefined)?.adult === true &&
            (body.consent as {
                terms?: unknown;
                privacy?: unknown;
                adult?: unknown;
                version?: unknown;
            } | null | undefined)?.version === this.config.legalVersion, 'consent_required', '请重新阅读并同意当前协议，确认已年满 18 周岁。');
        const enteredCode = typeof body.invitation === 'string' ? body.invitation.trim().toUpperCase() : '';
        const invitation = /^(?:[A-F0-9]{4}-){4}[A-F0-9]{4}$/.test(enteredCode) ? enteredCode.replaceAll('-', '') : enteredCode;
        const rawId = typeof body.xiaohongshu_id === 'string' ? body.xiaohongshu_id.trim() : '';
        requireValue(!rawId || !invitation, 'registration_identity_conflict', '小红书号和内测邀请码请选择一种填写。');
        requireValue(rawId || invitation, 'registration_identity_required', '请填写小红书号，或切换使用内测邀请码。');
        if (rawId)
            requireValue(!xiaohongshuError(rawId), 'invalid_xiaohongshu', xiaohongshuError(rawId));
        else
            requireValue(/^[A-Z0-9_-]{4,20}$/.test(invitation), 'invalid_invitation', '请输入有效的内测邀请码。');
        const xiaohongshu = rawId ? normalizeXiaohongshu(rawId) : null;
        const now = this.now();
        // Commit admission before waiting on SK allocation: failed allocation must
        // still consume its attempt, without serializing all users behind one IP.
        const limit = await this.unit.transaction(c => this.limits(c, [['register-ip', ip, 30, 900]], now));
        if (limit)
            throw limit;
        const result = await this.unit.transaction(async (c) => {
            await this.lock(c, email);
            const { rows: [existing] } = await c.findEmail([email]);
            if (existing) {
                // Recover a lost registration response without allocating another SK.
                const throttle = await this.limits(c, [['login-email', email, 5, 900]], now);
                if (throttle)
                    return { error: throttle };
                if (!await passwordMatches(password, existing.password_hash))
                    return { error: invalidCode() };
                const { rows: [owner] } = await c.registrationIdentity([existing.account_id]);
                requireValue(existing.credential !== null && existing.invitation === invitation && (!xiaohongshu || owner?.xiaohongshu_id === xiaohongshu), 'registration_identity_mismatch', '注册身份与该邮箱不匹配，请使用邮箱登录。');
                return this.activeSession(c, existing);
            }
            const emailKey = this.key('email', email);
            const { rows: [challenge] } = await c.lockChallenge([emailKey]);
            if (!challenge || challenge.state !== 'sent' || +challenge.expires_at <= now || challenge.attempts >= ATTEMPTS)
                return { error: invalidCode() };
            const expected = this.key('code', email, challenge.generation, body.code);
            if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(challenge.digest, 'hex'))) {
                await c.recordBadCode([emailKey]);
                return { error: invalidCode() };
            }
            // Lock until registration commits. Concurrent users, pause and delete
            // cannot consume or invalidate the same code halfway through allocation.
            if (xiaohongshu)
                await claimXiaohongshu(c, xiaohongshu);
            let invite;
            if (invitation) {
                ({ rows: [invite] } = await c.lockInvitation([invitation, this.config.appId]));
                requireValue(invite && invite.state === 'active' && !invite.used_by, 'invalid_invitation', '邀请码无效、已使用或已暂停，请联系邀请人。');
                if (invite.policy_tenant_id !== null)
                    requireValue(await c.policyEnabled(invite.policy_tenant_id), 'invalid_invitation', '邀请码绑定的规则已停用，请联系邀请人。');
            }
            const hash = await passwordHash(password);
            let subject = 'xyr_' + this.key('allocation', email);
            // A renamed login keeps its original device. A later registration of its
            // released address needs a fresh subject which also survives a lost response.
            while (await c.allocationExists(subject))
                subject = 'xyr_' + this.key('next-allocation', subject);
            // The control-plane transaction deduplicates this stable subject. If its
            // response or our COMMIT is lost, retry must return the original device.
            const allocated = await this.provision!(subject);
            requireValue(allocated.app_id === this.config.appId, 'allocation_mismatch', '注册应用配置不一致。', 'unavailable');
            const { rows: [account] } = await c.allocateAccount([id('acc'), allocated.tenant_id, allocated.device_id]);
            if (account.product_status !== 'active')
                return { error: unavailableAccount(account) };
            await c.saveRegistrationIdentity([account.id, xiaohongshu, xiaohongshu ? 'xiaohongshu' : 'invitation']);
            await c.insertIdentity(['email', email, account.id]);
            const token = await c.bindToken([digest(allocated.issued_sk), account.id, allocated.key_id]);
            requireValue(token.rows.length === 1, 'allocation_mismatch', '注册身份归属不一致，请联系管理员。', 'conflict');
            const { rows: [saved] } = await c.saveEmail([email, account.id, hash, this.credential.seal(allocated.issued_sk), subject, this.config.legalVersion, invitation]);
            await c.consumeChallenge([emailKey]);
            if (invite)
                await c.consumeInvitation([invite.id, account.id, new Date(now)]);
            await this.effects?.registered(c.handle(), { id: account.id, tenant_id: allocated.tenant_id, upstream_user_id: allocated.device_id }, friendCode);
            return { value: this.session(saved) };
        });
        if (result.error)
            throw result.error;
        return result.value;
    }
    async createCustomer(actor: { id: string; role: string; tenant_id?: unknown; registration_app_id?: string }, body: unknown, requestId: unknown) {
        requireValue(['superadmin', 'admin', 'dealer'].includes(actor.role) &&
            (actor.role === 'superadmin' || typeof actor.tenant_id === 'string' && actor.tenant_id), 'permission_denied', '需要账号管理权限。', 'forbidden');
        requireValue(typeof requestId === 'string' && /^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId), 'idempotency_key_required', '缺少创建操作标识。');
        fields(body, ['name', 'email', 'password', 'is_beta', 'display_bio', 'display_avatar', 'phone', 'xiaohongshu_id']);
        const email = loginEmail(body.email), password = passwordValue(body.password);
        requireValue(typeof body.name === 'string' && body.name.trim() && body.name.length <= 200 && !body.name.includes('\0'), 'invalid_name', '请填写最多 200 字的账号名称。');
        requireValue(typeof body.is_beta === 'boolean', 'invalid_beta', '请选择内测标记。');
        const name = body.name.trim(), beta = body.is_beta;
        const tenant = actor.role === 'superadmin' ? 'root' : actor.tenant_id as string;
        const display = { name,
            ...('display_bio' in body && { bio: text(body.display_bio, '个人简介', 2000) }),
            ...('display_avatar' in body && { avatar: text(body.display_avatar, '头像', 300000) })
        };
        const phone = body.phone;
        requireValue(phone === undefined || (typeof phone === 'string' && /^[+]?[0-9]{7,15}$/.test(phone)),
            'invalid_phone', '请输入 7 至 15 位数字的联系电话，可带 + 国家区号。');
        let xiaohongshu: string | undefined;
        if ('xiaohongshu_id' in body) {
            const raw = body.xiaohongshu_id;
            requireValue(typeof raw === 'string' && !xiaohongshuError(raw), 'invalid_xiaohongshu', xiaohongshuError(String(raw)));
            xiaohongshu = normalizeXiaohongshu(raw);
        }
        // Keep request keys issued before optional profile fields were supported replayable.
        const profile = display.bio !== undefined || display.avatar !== undefined || phone || xiaohongshu
            ? [{ bio: display.bio, avatar: display.avatar, phone, xiaohongshu }] : [];
        const fingerprint = this.key('admin-create-customer', actor.id, tenant, email, name, beta, password, ...profile);
        return this.unit.transaction(async c => {
            await c.lockEmail(['product-admin:' + actor.id]);
            const replay = await c.accountCreationReplay(actor.id, requestId);
            if (replay) {
                requireValue(replay.fingerprint === fingerprint, 'idempotency_conflict', '相同操作标识已用于其他请求。', 'conflict');
                return replay.result;
            }
            await this.lock(c, email);
            requireValue(!(await c.findEmail([email])).rows.length, 'email_registered', '该邮箱已注册。', 'conflict');
            if (xiaohongshu) await claimXiaohongshu(c, xiaohongshu);
            const hash = await passwordHash(password), accountId = id('acc');
            await c.insertLocalAccount(accountId, tenant);
            await c.insertIdentity(['email', email, accountId]);
            await c.saveEmail([email, accountId, hash, null, null, '', '']);
            return c.finishAdminCreation({ accountId, tenant, actorId: actor.id, requestId, fingerprint, display, phone, xiaohongshu, beta });
        });
    }
    session(row: EmailAccount) {
        return { account_id: row.account_id, issued_sk: row.credential === null ? null : this.credential.open(row.credential) };
    }
    async rotateSk(accountId: string, sessionDigest: string, operationId: string) {
        requireValue(this.rotation, 'sk_rotation_unavailable', '暂时无法更新设备密钥。', 'unavailable');
        return this.rotation.execute(accountId, sessionDigest, operationId);
    }
    async login(body: unknown, ip: string, appealOnly = false) {
        fields(body, ['email', 'password']);
        const email = loginEmail(body.email), password = passwordValue(body.password);
        // A broad request budget bounds password hashing even for valid accounts.
        // Keep it separate from the tighter failed-password budgets below.
        const admission = await this.unit.transaction(c => this.limits(c, [['login-requests-ip', ip, 600, 900]], this.now()));
        if (admission)
            throw admission;
        const result = await this.unit.transaction(async (c) => {
            await this.lock(c, email);
            const error = await this.limits(c, [['login-ip', ip, 30, 900], ['login-email', email, 5, 900]], this.now());
            if (error)
                return { error };
            const { rows: [row] } = await c.findEmail([email]);
            const matched = await passwordMatches(password, row?.password_hash);
            if (!row || !matched)
                return { error: new BusinessError('unauthorized', 'invalid_credentials', '邮箱或密码不正确。') };
            // Refund only this successful attempt. Never clear other users' failures
            // on a shared office IP. These rows stay locked until the transaction ends.
            await c.refundIpAttempt([this.key('limit', 'login-ip', ip)]);
            await c.clearEmailAttempts([this.key('limit', 'login-email', email)]);
            if (!appealOnly && this.managedSk) {
                const recovered = await this.managedSk.recoverLogin(c, row.account_id);
                if (recovered) return this.activeSession(c, { ...row, credential: recovered });
            }
            if (!appealOnly && row.credential && this.rotation) {
                const credential = await this.rotation.recover(c, row.account_id);
                if (credential) return this.activeSession(c, { ...row, credential });
            }
            return this.activeSession(c, row, appealOnly);
        });
        if (result.error)
            throw result.error;
        if (!appealOnly && result.value.issued_sk && this.verifyLoginDevice) {
            const binding = await this.unit.repository.loginDevice(result.value.account_id, digest(result.value.issued_sk));
            requireValue(binding, 'sk_binding_changed', '无法确认登录设备的归属，请联系管理员。', 'conflict');
            await this.verifyLoginDevice(binding);
        }
        return result.value;
    }
}
