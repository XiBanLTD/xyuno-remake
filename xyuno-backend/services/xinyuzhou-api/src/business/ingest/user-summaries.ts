import { BusinessError, requireValue } from '../rules.js';
import { ingestBatchLimit, parseAccountSummary } from '../../shared/ingest.js';
import type { UserSummaryRow, UserSummaryStore } from '../ports/user-summaries.js';
const accountPattern = /^[\w.:@-]{1,160}$/;
export type SummaryResult = { index: number; result: 'accepted' | 'duplicate' | 'stale' | 'rejected'; reason?: string; field?: string };
export interface SummaryActor { role: string; tenant_id?: string | null }
export interface SummaryQuery { q?: string; tenant_id?: string; status?: string; limit?: string; cursor?: string; mode?: string }
const encode = (row: UserSummaryRow) => Buffer.from(JSON.stringify([row.page_at, row.account_id])).toString('base64url');
function decode(cursor: string) {
    try {
        const [at, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
        if (typeof at === 'string' && typeof id === 'string' && Number.isFinite(Date.parse(at))) return { at, id };
    } catch { /* fall through */ }
    throw new BusinessError('invalid', 'invalid_cursor', '分页游标无效，请重新查询。');
}
/** Account summaries posted by Client servers (one shared Client database), searched locally by operators. */
export class UserSummaries {
    constructor(private readonly store: UserSummaryStore) {}
    /** One bad item never blocks the rest of the batch; the Client retries only what was not accepted. */
    async receive(items: unknown, dryRun = false): Promise<SummaryResult[]> {
        requireValue(Array.isArray(items) && items.length > 0 && items.length <= ingestBatchLimit,
            'invalid_request', `每批需要 1 至 ${ingestBatchLimit} 条记录。`);
        const results: SummaryResult[] = [];
        for (const [index, item] of items.entries()) {
            const parsed = parseAccountSummary(item);
            if (!parsed.ok) { results.push({ index, result: 'rejected', reason: parsed.reason, ...(parsed.field ? { field: parsed.field } : {}) }); continue; }
            results.push({ index, result: dryRun ? 'accepted' : await this.store.apply(parsed.value) });
        }
        return results;
    }
    /** Asks for a fresh copy from the Client; the background sync does the read. */
    requestSync(accountId: string) { return this.store.requestSync(accountId); }
    private scope(actor: SummaryActor) {
        const tenant = actor.role === 'superadmin' ? null : actor.tenant_id ?? null;
        requireValue(actor.role === 'superadmin' || (tenant && ['dealer', 'admin'].includes(actor.role)),
            'tenant_required', '当前账号缺少租户范围。', 'forbidden');
        return tenant;
    }
    /** One user's full data as last copied from the Client. Never reads the Client. */
    async detail(actor: SummaryActor, accountId: string) {
        const tenant = this.scope(actor);
        requireValue(accountPattern.test(accountId), 'not_found', '用户不存在或无权查看。', 'missing');
        const row = await this.store.get(accountId);
        // A user without a known tenant is only visible to the superadmin, as in the list.
        requireValue(row && (tenant === null || row.tenant_id === tenant), 'not_found', '用户不存在或无权查看。', 'missing');
        return row;
    }
    async search(actor: SummaryActor, query: SummaryQuery) {
        const tenant = this.scope(actor);
        // A browser-supplied tenant can only narrow the actor's own scope.
        if (query.tenant_id) requireValue(tenant === null || query.tenant_id === tenant, 'permission_denied', '只能查看当前租户的用户。', 'forbidden');
        const mode = query.mode ?? 'local';
        requireValue(mode === 'local' || mode === 'deep', 'invalid_mode', '搜索方式无效。');
        if (mode === 'deep') throw new BusinessError('unprocessable', 'deep_search_unavailable', '深度搜索尚未开放，待 Client 服务接入后提供。');
        const text = (query.q ?? '').trim();
        requireValue(text.length <= 100 && !text.includes('\0'), 'invalid_query', '搜索内容最多 100 个字符。');
        const status = query.status ?? '';
        requireValue(status.length <= 40 && !status.includes('\0'), 'invalid_status', '状态筛选无效。');
        const limit = query.limit === undefined ? 25 : Number(query.limit);
        requireValue(Number.isInteger(limit) && limit >= 1 && limit <= 100, 'invalid_limit', '每页数量需在 1 至 100 之间。');
        const rows = await this.store.search({
            tenant: query.tenant_id ?? tenant, text, status, limit: limit + 1,
            ...(query.cursor ? { after: decode(query.cursor) } : {}),
        });
        const items = rows.slice(0, limit).map(({ page_at: _page, ...row }) => row);
        return { items, next_cursor: rows.length > limit ? encode(rows[limit - 1]) : null, mode };
    }
}
