import { BusinessError } from '../rules.js';
export interface LegacyModerationAccount {
    id: string;
    tenant_id: string;
    grants: readonly string[];
}
export interface LegacyModerationCredentials {
    AccessKeyId: string;
    AccessKeySecret: string;
    SecurityToken: string;
    Expiration: string;
}
export interface LegacyModerationIssuer {
    configured(): boolean;
    issue(scope: string): Promise<LegacyModerationCredentials>;
}
export class LegacyModerationTokenService {
    private sessions = new Map<string, {
        until: number;
        pending?: Promise<LegacyModerationCredentials>;
        failed?: boolean;
        inflight?: boolean;
    }>();
    constructor(private issuer: LegacyModerationIssuer, private now: () => number = Date.now) { }
    get enabled() { return this.issuer.configured(); }
    async token(account: LegacyModerationAccount): Promise<LegacyModerationCredentials> {
        if (!this.enabled || !account.grants.includes('chat:text'))
            throw new BusinessError('forbidden', 'moderation_unavailable', '当前账号未启用输入检测。');
        const now = this.now();
        for (const [key, entry] of this.sessions)
            if (!entry.inflight && entry.until <= now)
                this.sessions.delete(key);
        const key = JSON.stringify([account.tenant_id, account.id]);
        const existing = this.sessions.get(key);
        if (existing?.failed)
            throw this.unavailable();
        if (existing?.pending)
            return existing.pending;
        if (this.sessions.size >= 5000)
            throw new BusinessError('unavailable', 'moderation_busy', '检测授权暂时繁忙。');
        const entry: {
            until: number;
            pending?: Promise<LegacyModerationCredentials>;
            failed?: boolean;
            inflight?: boolean;
        } = {
            until: now + 13 * 60000,
            inflight: true,
        };
        const pending = Promise.resolve()
            .then(() => this.issuer.issue(key))
            .then(credentials => {
            const expiration = Date.parse(credentials.Expiration);
            if (!(expiration > this.now() + 120000))
                throw Error('moderation_token_unavailable');
            if (this.sessions.get(key) === entry) {
                entry.until = Math.min(entry.until, expiration - 120000);
                entry.inflight = false;
            }
            return credentials;
        })
            .catch(() => {
            if (this.sessions.get(key) === entry) {
                this.sessions.set(key, { until: this.now() + 5000, failed: true });
            }
            throw this.unavailable();
        });
        entry.pending = pending;
        this.sessions.set(key, entry);
        return pending;
    }
    private unavailable() { return new BusinessError('unavailable', 'moderation_token_unavailable', '检测授权暂时不可用，请稍后重试。'); }
}
