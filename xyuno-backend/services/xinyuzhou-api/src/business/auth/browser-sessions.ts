import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { requireValue } from '../rules.js';
import type { BrowserSessionUnit, BrowserCredential, BrowserIdentity, BrowserContext, BrowserCookies, BrowserSession, SessionSignals } from '../ports/browser-sessions.js';
const DAY = 86400000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const equal = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export class BrowserSessionsService {
    private readonly cleanups = new Set<() => void>();
    private readonly watchers = new Map<string, Set<() => void>>();
    constructor(private readonly unit: BrowserSessionUnit, private readonly credential: BrowserCredential, private readonly identity: BrowserIdentity, private readonly config?: {
        publicOrigin?: string;
    } | null, private readonly signals?: SessionSignals) { }
    watch(token: string, revoked: () => void) {
        if (!token)
            return () => { };
        const digest = hash(token), listeners = this.watchers.get(digest) || new Set<() => void>();
        listeners.add(revoked);
        this.watchers.set(digest, listeners);
        let checking = false, stopped = false;
        // A notification is only a hint. Durable checks also close idle sockets
        // after missed notifications, account suspension or session expiry.
        const check = async () => {
            if (checking || stopped) return;
            checking = true;
            try {
                if (!await this.unit.repository.readActive(digest) && !stopped) revoked();
            } catch { if (!stopped) revoked(); }
            finally { checking = false; }
        };
        const unwatch = this.signals?.watch(digest, () => { void check(); });
        const timer = setInterval(() => { void check(); }, 5000);
        timer.unref();
        const cleanup = () => {
            stopped = true;
            clearInterval(timer);
            unwatch?.();
            this.cleanups.delete(cleanup);
            listeners.delete(revoked);
            if (!listeners.size)
                this.watchers.delete(digest);
        };
        this.cleanups.add(cleanup);
        return cleanup;
    }
    async close() {
        for (const cleanup of this.cleanups) cleanup();
        await this.signals?.close();
    }
    revoke(digest: string) {
        for (const listener of this.watchers.get(digest) || [])
            listener();
        this.watchers.delete(digest);
        // Called only after the durable delete commits. Failure cannot turn a
        // committed logout/rotation into a failed response; polling is fallback.
        void this.signals?.publish(digest).catch(() => { });
    }
    origin(context: BrowserContext) { requireValue(this.config?.publicOrigin && context.origin === this.config.publicOrigin && context.fetchSite !== 'cross-site', 'origin_not_allowed', '拒绝跨站认证请求。', 'forbidden'); }
    csrf(digest: string) { return createHmac('sha256', this.credential.token).update('browser-csrf:' + digest).digest('hex'); }
    async read(context: BrowserContext, { write = false, websocket = false } = {}) {
        const token = context.token;
        requireValue(token, 'session_expired', '登录已过期，请重新登录。', 'unauthorized');
        const digest = hash(token), row = await this.unit.repository.readActive(digest);
        requireValue(row, 'session_expired', '登录已过期，请重新登录。', 'unauthorized');
        if (write || websocket)
            this.origin(context);
        if (write || context.csrfToken !== undefined)
            requireValue(equal(context.csrfToken, this.csrf(digest)), 'csrf_required', '页面验证已失效，请刷新后重试。', 'forbidden');
        if (+row.idle_until < Date.now() + 7 * DAY - 300000)
            await this.unit.repository.extendIdle(digest);
        return { ...row, key: row.credential === null ? null : this.credential.open(row.credential) };
    }
    async authenticate(context: BrowserContext, restored?: BrowserSession & {
        key: string | null;
    } | null) {
        const row = restored || await this.read(context, { write: context.write, websocket: context.websocket });
        if (row.support_only)
            requireValue(!context.websocket && context.supportPathAllowed, 'support_only', '此会话仅可用于客服工单申诉，不能进入产品。', 'forbidden');
        if (row.key === null && context.websocket)
            requireValue(false, 'permission_denied', '该账号尚未开通实时资源。', 'forbidden');
        const account = row.key !== null ? await this.identity.authenticate('Bearer ' + row.key) : await this.localIdentity(row);

        requireValue(account.id === row.account_id && account.product_status === (row.support_only ? 'suspended' : 'active'), 'session_expired', '账号已变更，请重新登录。', 'unauthorized');
        requireValue(await this.unit.repository.existsLive(row.digest), 'session_expired', '登录已过期，请重新登录。', 'unauthorized');
        return account;
    }
    private async localIdentity(row: BrowserSession) {
        const account = await this.unit.repository.localAccount(row.account_id);
        requireValue(account, 'session_expired', '登录已过期，请重新登录。', 'unauthorized');
        return { ...account, identityKind: 'local', grants: [], limits: {}, credential: '', tokenHash: row.digest };
    }
    async issue(context: BrowserContext, cookies: BrowserCookies, key: string | null, accountId?: string, supportOnly = false) {
        this.origin(context);
        if (key !== null) {
            const account = await this.identity.authenticate('Bearer ' + key);
            requireValue(account.product_status === (supportOnly ? 'suspended' : 'active') && (!accountId || accountId === account.id), 'account_unavailable', '账号无法登录，请联系客服。', 'forbidden');
            accountId = account.id;
        }
        requireValue(accountId, 'account_unavailable', '账号无法登录，请联系客服。', 'forbidden');
        const owner = accountId;
        const token = randomBytes(32).toString('hex'), digest = hash(token), previous = context.token;
        await this.unit.transaction(async (repository) => {
            const status = await repository.accountStatusForShare(owner);
            requireValue(status === (supportOnly ? 'suspended' : 'active'), 'account_unavailable', '账号已被停用，可通过客服工单申诉。', 'forbidden');
            if (previous)
                await repository.remove(hash(previous));
            await repository.insert(digest, owner, key === null ? null : this.credential.seal(key), supportOnly);
        });
        if (previous)
            this.revoke(hash(previous));
        cookies.set(token, supportOnly ? 1800 : 30 * 86400);
        return { account_id: owner, csrf_token: this.csrf(digest), ...(supportOnly ? { support_only: true } : {}) };
    }
    async restore(context: BrowserContext) { const row = await this.read(context); await this.authenticate(context, row); return { account_id: row.account_id, csrf_token: this.csrf(row.digest) }; }
    async exchange(context: BrowserContext, cookies: BrowserCookies, body: Record<string, unknown>) {
        this.origin(context);
        requireValue(Object.keys(body).length === 1 && typeof body.sk === 'string' && /^sk-[^\s]+\.[^\s]+$/.test(body.sk) && body.sk.length <= 1024, 'invalid_api_key', '登录信息无效，请重新登录。', 'unauthorized');
        return this.issue(context, cookies, body.sk);
    }
    async logout(context: BrowserContext, cookies: BrowserCookies) {
        this.origin(context);
        if (context.token) {
            const digest = hash(context.token);
            requireValue(equal(context.csrfToken, this.csrf(digest)), 'csrf_required', '页面验证已失效，请刷新后重试。', 'forbidden');
            await this.unit.repository.remove(digest);
            this.revoke(digest);
        }
        cookies.set('', 0);
        return { logged_out: true };
    }
    collect() { return this.unit.repository.collect(); }
}
