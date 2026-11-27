import { BusinessError, requireValue } from '../rules.js';
import { ingestBatchLimit, parseEntity } from '../../shared/ingest.js';
import type { AccountFilters, AccountOrder, AccountRow, AccountSortField, UserSummaryStore } from '../ports/user-summaries.js';
const accountPattern = /^[\w.:@-]{1,160}$/;
export type SummaryResult = { index: number; result: 'accepted' | 'duplicate' | 'stale' | 'rejected'; reason?: string; field?: string };
export interface SummaryActor { role: string; tenant_id?: string | null }
/** Query of the account list; every value is the raw string from the request. */
export interface AccountQuery {
    q?: string; tenant_id?: string; status?: string; beta?: string; sources?: string; missing?: string; sort?: string;
    limit?: string; cursor?: string; page?: string; mode?: string;
}
const statuses = ['active', 'suspended', 'deactivated'], sourceNames = ['admin', 'xiaohongshu', 'invitation', 'unknown'];
const sortFields: AccountSortField[] = ['created_at', 'name', 'online_ms', 'last_active_at', 'used_data_bytes', 'is_beta', 'product_status', 'registration_source'];
export const exportLimit = 100000;
const csvCell = (value: unknown) => '"' + String(value ?? '').replace(/^[\s]*[=+@-]/, match => "'" + match).replaceAll('"', '""') + '"';
const csvRow = (values: unknown[]) => values.map(csvCell).join(',');
const statusLabel: Record<string, string> = { active: '正常', suspended: '已停用', deactivated: '已注销' };
const sourceLabel: Record<string, string> = { xiaohongshu: '小红书', invitation: '邀请码', admin: '后台创建' };
function order(sort: string | undefined): AccountOrder {
    if (!sort) return { field: 'created_at', direction: 'desc' };
    const [field, direction, ...rest] = sort.split(':');
    requireValue(!rest.length && (sortFields as string[]).includes(field) && (direction === 'asc' || direction === 'desc'), 'invalid_sort', '账号排序字段或方向无效。');
    return { field: field as AccountSortField, direction: direction as 'asc' | 'desc' };
}
function csvList(value: string | undefined, allowed: string[], code: string, message: string) {
    if (!value) return [];
    const list = value.split(',');
    requireValue(list.every(item => allowed.includes(item)), code, message);
    return [...new Set(list)];
}
/** The sort value of a cursor must fit the type of its sort key, as the original list checked. */
function position(cursor: string, sort: AccountOrder) {
    requireValue(cursor.length <= 16384, 'invalid_pagination', '分页标识过长。');
    let parts: unknown;
    try { parts = JSON.parse(Buffer.from(cursor, 'base64url').toString()); }
    catch { throw new BusinessError('invalid', 'invalid_pagination', '分页标识无效。'); }
    const key = sort.field + ':' + sort.direction, isDefault = key === 'created_at:desc';
    requireValue(Array.isArray(parts) && (parts.length === 3 ? parts[2] === key : isDefault && parts.length === 2), 'invalid_pagination', '分页标识与排序方式不匹配。');
    const [value, id] = parts as [unknown, unknown];
    requireValue(typeof id === 'string' && id.length > 0 && id.length <= 160 && !id.includes('\0'), 'invalid_pagination', '分页标识无效。');
    const valid = sort.field === 'is_beta' ? value === 'true' || value === 'false'
        : ['name', 'product_status', 'registration_source'].includes(sort.field) ? value === null || (typeof value === 'string' && !value.includes('\0'))
        : sort.field === 'online_ms' || sort.field === 'used_data_bytes' ? value === null || (typeof value === 'string' && /^\d{1,19}$/.test(value))
        : value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
    requireValue(valid, 'invalid_pagination', '分页标识无效。');
    return { value: value as string | null, id: id as string };
}
/** Account data posted by Client servers and copied from them in the background; the operator pages read only this. */
export class UserSummaries {
    constructor(private readonly store: UserSummaryStore) {}
    /** One bad item never blocks the rest of the batch; the Client retries only what was not accepted. */
    async receive(items: unknown, dryRun = false): Promise<SummaryResult[]> {
        requireValue(Array.isArray(items) && items.length > 0 && items.length <= ingestBatchLimit,
            'invalid_request', `每批需要 1 至 ${ingestBatchLimit} 条记录。`);
        const results: SummaryResult[] = [];
        for (const [index, item] of items.entries()) {
            const parsed = parseEntity(item);
            if (!parsed.ok) { results.push({ index, result: 'rejected', reason: parsed.reason, ...(parsed.field ? { field: parsed.field } : {}) }); continue; }
            if (dryRun) { results.push({ index, result: 'accepted' }); continue; }
            results.push({ index, result: parsed.type === 'account.stats' ? await this.store.applyStats(parsed.value) : await this.store.apply(parsed.value) });
        }
        return results;
    }
    /** Asks for a fresh copy from the Client; the background sync does the read. */
    requestSync(accountId: string, urgent = false) { return this.store.requestSync(accountId, urgent); }
    private scope(actor: SummaryActor) {
        const tenant = actor.role === 'superadmin' ? null : actor.tenant_id ?? null;
        requireValue(actor.role === 'superadmin' || (tenant && ['dealer', 'admin'].includes(actor.role)),
            'tenant_required', '当前账号缺少租户范围。', 'forbidden');
        return tenant;
    }
    private filters(actor: SummaryActor, query: AccountQuery): AccountFilters {
        const tenant = this.scope(actor);
        // A browser-supplied tenant can only narrow the actor's own scope.
        if (query.tenant_id) requireValue(tenant === null || query.tenant_id === tenant, 'permission_denied', '只能查看当前租户的用户。', 'forbidden');
        const text = (query.q ?? '').trim();
        requireValue(text.length <= 200 && !text.includes('\0'), 'invalid_query', '搜索内容最多 200 个字符。');
        const beta = csvList(query.beta, ['true', 'false'], 'invalid_beta', '内测标记无效。');
        return {
            tenant: query.tenant_id ?? tenant, text,
            statuses: csvList(query.status, statuses, 'invalid_status', '账号状态不支持该值。'),
            sources: csvList(query.sources, sourceNames, 'invalid_filter', '注册来源无效。'),
            beta: beta.length === 1 ? beta[0] === 'true' : null, missing: query.missing === 'true',
        };
    }
    /** One user's full data as last copied from the Client. Never reads the Client. */
    async detail(actor: SummaryActor, accountId: string, before = '') {
        const tenant = this.scope(actor);
        requireValue(accountPattern.test(accountId), 'not_found', '用户不存在或无权查看。', 'missing');
        const row = await this.store.get(accountId);
        // A user without a known tenant is only visible to the superadmin, as in the list.
        requireValue(row && (tenant === null || row.tenant_id === tenant), 'not_found', '用户不存在或无权查看。', 'missing');
        requireValue(!before || (/^\d{4}-\d{2}-\d{2}$/.test(before) && Number.isFinite(Date.parse(before))),
            'invalid_date', '日期无效。');
        if (row.detail && Array.isArray(row.detail.days)) {
            const days = (row.detail.days as { day: string }[]).filter(day => !before || day.day < before);
            return { ...row, detail: { ...row.detail, days: days.slice(0, 90),
                next_day: days.length > 90 ? days[89].day : row.detail.next_day ?? null } };
        }
        return row;
    }
    async list(actor: SummaryActor, query: AccountQuery) {
        const filters = this.filters(actor, query);
        const mode = query.mode ?? 'local';
        requireValue(mode === 'local' || mode === 'deep', 'invalid_mode', '搜索方式无效。');
        if (mode === 'deep') throw new BusinessError('unprocessable', 'deep_search_unavailable', '深度搜索尚未开放，待 Client 服务接入后提供。');
        const limit = query.limit === undefined ? 30 : Number(query.limit);
        requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', 'limit must be 1–100');
        const sort = order(query.sort);
        const after = query.cursor ? position(query.cursor, sort) : undefined;
        const requested = query.page === undefined ? undefined : Number(query.page);
        requireValue(requested === undefined || (!query.cursor && /^[1-9]\d*$/.test(query.page!) && Number.isSafeInteger(requested)),
            'invalid_pagination', '页码须为正整数，且不能与游标同时使用。');
        const total = await this.store.count(filters);
        const page = requested === undefined ? undefined : Math.min(requested, Math.max(1, Math.ceil(total / limit)));
        const rows = await this.store.list({ filters, order: sort, limit: limit + 1, offset: page === undefined ? 0 : (page - 1) * limit, ...(after ? { after } : {}) });
        const items = rows.slice(0, limit), last = items.at(-1);
        const { online, stats_at } = await this.store.online(filters.tenant);
        return {
            items: items.map(({ order_value: _value, ...row }) => row), total, ...(page === undefined ? {} : { page }), online,
            stats_synced_at: stats_at,
            next_cursor: rows.length > limit && last ? Buffer.from(JSON.stringify([last.order_value, last.account_id, sort.field + ':' + sort.direction])).toString('base64url') : null,
        };
    }
    /** CSV of the filtered accounts, with the columns of the original export. */
    async export(actor: SummaryActor, query: AccountQuery) {
        const rows = await this.store.export(this.filters(actor, query), exportLimit + 1);
        requireValue(rows.length <= exportLimit, 'export_too_large', '结果超过十万条，请缩小筛选范围后导出。');
        const minutes = (row: AccountRow) => row.online_ms === null ? '' : Math.floor(Number(row.online_ms) / 60000);
        return {
            filename: '芯宇宙账号.csv',
            csv: '\uFEFF' + [
                csvRow(['小红书号', '账号昵称', '账号ID', '内测标记', '状态', '累计在线分钟', '最近活跃', '注册来源', '注册时间']),
                ...rows.map(a => csvRow([a.xiaohongshu_id || '未填写', a.display_name || '未命名账号', a.account_id, a.is_beta ? '是' : '否',
                    statusLabel[a.status ?? ''] ?? a.status ?? '', minutes(a), a.last_active_at?.toISOString() ?? '',
                    sourceLabel[a.registration_source ?? ''] || '未填写', a.created_at?.toISOString() ?? '']))].join('\r\n') + '\r\n',
        };
    }
}
