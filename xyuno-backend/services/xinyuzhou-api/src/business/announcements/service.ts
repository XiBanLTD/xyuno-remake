import { createHash, randomUUID } from 'node:crypto';
import { fields, methodNotAllowed, requireValue, revision, text } from '../rules.js';
import type { Announcement, AnnouncementContent, AnnouncementRepository, AnnouncementStore } from '../ports/announcements.js';
type Actor = {
    id: string;
    role: string;
    tenant_id?: string | null;
};
function scope(actor: Actor) {
    requireValue(['superadmin', 'dealer', 'admin'].includes(actor.role), 'permission_denied', '当前身份无权管理公告。', 'forbidden');
    if (actor.role === 'superadmin')
        return null;
    requireValue(typeof actor.tenant_id === 'string' && actor.tenant_id.length > 0, 'tenant_required', '当前身份缺少租户范围。', 'forbidden');
    return actor.tenant_id;
}
function content(body: Record<string, unknown>): AnnouncementContent {
    const expires = body.expires_at;
    requireValue(expires === null || typeof expires === 'string' && /^\d{4}-\d\d-\d\dT/.test(expires) && Number.isFinite(Date.parse(expires)), 'invalid_expiration', '截止时间须为有效时间或 null。');
    return { title: text(body.title, '公告标题', 200, true), content: text(body.content, '公告正文', 20000, true), expires_at: expires === null ? null : new Date(expires).toISOString() };
}
function canonical(value: unknown): string {
    if (Array.isArray(value)) {
        return '[' + value.map(canonical).join(',') + ']';
    }
    if (value && typeof value === 'object') {
        const object = value as Record<string, unknown>;
        return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
    }
    return JSON.stringify(value);
}
function draft(row: Announcement): AnnouncementContent {
    return { title: row.title, content: row.content, expires_at: row.expires_at };
}
function project(row: Announcement, now: string) {
    const published = row.published;
    const changed = published !== null && canonical(draft(row)) !== canonical({
        title: published.title,
        content: published.content,
        expires_at: published.expires_at,
    });
    let status = 'draft';
    if (published) {
        status = !row.online ? 'offline'
            : published.expires_at !== null && published.expires_at <= now ? 'expired'
            : 'published';
    }
    return { ...row, status, draft_changed: changed };
}
async function load(store: AnnouncementStore, tenant: string | null, id: string) {
    const row = await store.get(tenant, id);
    requireValue(row, 'not_found', '公告不存在。', 'missing');
    return row;
}
export class AnnouncementsService {
    constructor(private readonly repository: AnnouncementRepository, private readonly now = () => new Date().toISOString(), private readonly id = () => randomUUID()) { }
    async read(actor: Actor, id: string | undefined, query: ReadonlyMap<string, string>) {
        const own = scope(actor), filter = query.get('tenant_id');
        requireValue(!filter || own === null || filter === own, 'permission_denied', '无权读取其他租户公告。', 'forbidden');
        const tenant = own ?? filter ?? null, now = this.now();
        return this.repository.transaction(tenant, false, async (store) => {
            if (id)
                return project(await load(store, tenant, id), now);
            const page = Number(query.get('page') ?? 1), pageSize = Number(query.get('page_size') ?? 20), status = query.get('status') ?? 'all', q = (query.get('q') ?? '').toLocaleLowerCase();
            requireValue(Number.isSafeInteger(page) && page >= 1 && page <= 1000000 && Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 100, 'invalid_pagination', '分页参数无效。');
            requireValue(['all', 'draft', 'published', 'offline', 'expired'].includes(status), 'invalid_status', '公告状态无效。');
            const rows = await store.list(tenant, { page, page_size: pageSize, status, q, now, client: false });
            return { items: rows.items.map(row => project(row, now)), total: rows.total, page, page_size: pageSize, tenant_id: tenant, can_write: true };
        });
    }
    async summary(actor: Actor, query: ReadonlyMap<string, string>) {
        const own = scope(actor), filter = query.get('tenant_id');
        requireValue(!filter || own === null || filter === own, 'permission_denied', '无权读取其他租户公告。', 'forbidden');
        const tenant = own ?? filter ?? null, now = this.now(), q = (query.get('q') ?? '').toLocaleLowerCase();
        return this.repository.transaction(tenant, false, async (store) => ({ counts: await store.counts(tenant, { q, now }), as_of: now, tenant_id: tenant }));
    }
    async change(actor: Actor, method: string, id: string | undefined, action: string | undefined, input: unknown, key: unknown) {
        const own = scope(actor);
        requireValue(typeof key === 'string' && /^[A-Za-z0-9_.:-]{8,160}$/.test(key), 'idempotency_key_required', '写操作需要 Idempotency-Key。');
        const create = method === 'POST' && !id;
        if (!(create || method === 'PATCH' && !!id && !action || method === 'DELETE' && !!id && !action || method === 'POST' && !!id && ['publish', 'offline', 'schedule', 'unschedule'].includes(action ?? '')))
            methodNotAllowed(!id || action ? ['POST'] : ['PATCH', 'DELETE'], '不支持此操作。');
        fields(input, create ? ['title', 'content', 'expires_at', ...(own === null ? ['tenant_id'] : [])] : method === 'PATCH' ? ['title', 'content', 'expires_at', 'revision'] : action === 'schedule' ? ['revision', 'publish_at'] : ['revision']);
        const fingerprint = createHash('sha256').update(canonical({ method, id: id ?? null, action: action ?? null, input })).digest('hex');
        return this.repository.transaction(own, true, async (store) => {
            const operationScope = own ?? '';
            const previous = await store.operation(operationScope, actor.id, key);
            if (previous) {
                requireValue(previous.fingerprint === fingerprint, 'idempotency_conflict', '同一请求标识对应的内容已改变。', 'conflict');
                return previous.result;
            }
            const existing = create ? undefined : await load(store, own, id!);
            const tenant = create ? (own ?? text(input.tenant_id, '目标租户', 512, true)) : existing!.tenant_id;
            const now = this.now();
            let row: Announcement;
            if (create)
                row = { ...content(input), id: this.id(), tenant_id: tenant, revision: 1, online: false, published: null, created_at: now, updated_at: now };
            else {
                row = existing!;
                revision(input, row.revision);
                row = { ...row, revision: row.revision + 1, updated_at: now };
                const pending = row.schedule?.state === 'pending';
                if (method === 'PATCH') {
                    Object.assign(row, content(input));
                    // The scheduled publish was reviewed against the old draft; it never publishes edited text.
                    if (pending)
                        row.schedule = { ...row.schedule!, state: 'failed', error: '草稿已修改，原定时发布已取消，请重新排期。' };
                }
                if (pending && (action === 'publish' || action === 'offline'))
                    row.schedule = null;
                if (action === 'schedule') {
                    const at = input.publish_at;
                    requireValue(typeof at === 'string' && /^\d{4}-\d\d-\d\dT/.test(at) && Number.isFinite(Date.parse(at)), 'invalid_schedule', '定时发布时间无效。');
                    const publishAt = new Date(at).toISOString();
                    requireValue(Date.parse(publishAt) >= Date.parse(now) + 5 * 60000, 'invalid_schedule', '定时发布时间须晚于当前至少 5 分钟。');
                    requireValue(row.expires_at === null || row.expires_at > publishAt, 'invalid_schedule', '定时发布时间须早于截止时间。');
                    row.schedule = { publish_at: publishAt, revision: row.revision, actor_id: actor.id, state: 'pending' };
                }
                if (action === 'unschedule') {
                    requireValue(pending, 'not_scheduled', '当前没有待执行的定时发布。', 'conflict');
                    row.schedule = null;
                }
                if (method === 'DELETE')
                    requireValue(row.published === null, 'published_announcement', '仅从未发布的草稿可删除。', 'conflict');
                if (action === 'publish') {
                    requireValue(row.expires_at === null || row.expires_at > now, 'announcement_expired', '截止时间已到，请修改后再发布。');
                    row.published = { ...draft(row), published_at: now, revision: row.revision };
                    row.online = true;
                }
                if (action === 'offline') {
                    requireValue(row.published !== null, 'not_published', '公告尚未发布。', 'conflict');
                    row.online = false;
                }
            }
            if (method === 'DELETE')
                await store.remove(tenant, row.id);
            else
                await store.put(row);
            const result = method === 'DELETE' ? { id: row.id, deleted: true } : project(row, now);
            await store.audit(tenant, actor.id, create ? 'create' : action ?? method.toLowerCase(), row);
            await store.saveOperation(operationScope, actor.id, key, { fingerprint, result });
            return result;
        });
    }
    /**
     * Publishes due schedules one by one, each in its own write transaction, with the same checks as a manual publish.
     * A schedule whose draft changed or whose window passed is marked failed instead of published.
     */
    async publishDue(limit = 50) {
        const now = this.now();
        const due = await this.repository.transaction(null, false, store => store.dueSchedules(now, limit));
        let published = 0;
        for (const item of due) {
            published += await this.repository.transaction(item.tenant_id, true, async (store) => {
                const row = await store.get(item.tenant_id, item.id);
                const schedule = row?.schedule;
                if (!row || schedule?.state !== 'pending' || schedule.publish_at > now)
                    return 0;
                const at = this.now();
                if (schedule.revision !== row.revision || (row.expires_at !== null && row.expires_at <= at)) {
                    await store.put({ ...row, schedule: { ...schedule, state: 'failed', error: schedule.revision !== row.revision ? '草稿已变化，未执行定时发布。' : '截止时间已到，未执行定时发布。' } });
                    return 0;
                }
                const next: Announcement = { ...row, revision: row.revision + 1, updated_at: at, online: true,
                    published: { ...draft(row), published_at: at, revision: row.revision + 1 },
                    schedule: { ...schedule, state: 'done', published_at: at } };
                await store.put(next);
                await store.audit(row.tenant_id, schedule.actor_id, 'scheduled_publish', next);
                return 1;
            });
        }
        return published;
    }
    async forClient(tenant: string, id?: string, query: ReadonlyMap<string, string> = new Map()) {
        requireValue(typeof tenant === 'string' && tenant.length > 0 && tenant.length <= 512 && !tenant.includes('\0'), 'invalid_tenant', '租户身份无效。');
        const now = this.now();
        return this.repository.transaction(tenant, false, async (store) => {
            const page = Number(query.get('page') ?? 1), pageSize = Number(query.get('page_size') ?? 20);
            requireValue(Number.isSafeInteger(page) && page >= 1 && page <= 1000000 && Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 100, 'invalid_pagination', '分页参数无效。');
            const found = id ? { items: [await load(store, tenant, id)], total: 1 } : await store.list(tenant, { page, page_size: pageSize, status: 'published', q: '', now, client: true });
            const items = found.items.filter(row => row.online && row.published && (row.published.expires_at === null || row.published.expires_at > now)).map(row => ({ id: row.id, ...row.published! }));
            if (id) {
                requireValue(items[0], 'not_found', '公告不存在。', 'missing');
                return items[0];
            }
            return { items, total: found.total, page, page_size: pageSize };
        });
    }
}
