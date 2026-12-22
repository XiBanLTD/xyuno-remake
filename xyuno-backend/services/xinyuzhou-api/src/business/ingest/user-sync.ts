import type { UserData, UserSummaryDerived, UserSummaryStore } from '../ports/user-summaries.js';
/** The Client has no such account any more; retrying cannot help until it posts a summary again. */
export class UserDataGone extends Error {}
export interface UserDataReader { read(accountId: string, before?: string): Promise<UserData> }
const text = (value: unknown, max = 200) => typeof value === 'string' && value && value.length <= max && !value.includes('\0') ? value : null;
const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
/** Maps the current Client snapshot; the store protects newer revisions and requests arriving during the read. */
export function deriveSummary(data: UserData): UserSummaryDerived {
    const display = data.display && typeof data.display === 'object' ? data.display as Record<string, unknown> : {};
    return { tenant_id: text(data.tenant_id, 160), upstream_user_id: text(data.upstream_user_id, 160), display_name: text(display.name),
        status: text(data.product_status, 40), registration_source: text(data.registration_source, 40), created_at: time(data.created_at),
        xiaohongshu_id: text(data.xiaohongshu_id, 40), is_beta: typeof data.is_beta === 'boolean' ? data.is_beta : null,
        suspension_reason: text(data.suspension_reason, 500),
        account_revision: Number.isInteger(data.revision) && (data.revision as number) >= 0 ? data.revision as number : null,
        email: text(data.email, 320), phone: text(data.phone, 40) };
}
/** A round stops starting reads this long after its claim, so the 60 second lease cannot expire under an unread account. */
const ROUND_DEADLINE_MS = 45_000;
export interface SyncOptions { batch?: number; concurrency?: number; staleHours?: number; now?: () => number }
/** Copies each user's full data from the Client in the background. Pages never call the Client for this data. */
export class UserSync {
    private readonly batch: number; private readonly concurrency: number; private readonly staleHours: number;
    private readonly now: () => number;
    constructor(private readonly store: UserSummaryStore, private readonly reader: UserDataReader, options: SyncOptions = {}) {
        this.batch = options.batch ?? 20; this.concurrency = options.concurrency ?? 3; this.staleHours = options.staleHours ?? 24;
        this.now = options.now ?? Date.now;
    }
    /** Refresh recent days, then reuse the completed older copy once the pages overlap it. */
    private async readFullData(accountId: string): Promise<UserData> {
        const first = await this.reader.read(accountId);
        if (!Array.isArray(first.days) || !first.next_day) return first;
        const cached = (await this.store.get(accountId))?.detail;
        const oldDays = cached?.next_day === null && Array.isArray(cached.days)
            ? cached.days as { day: string; [key: string]: unknown }[] : [];
        const days = [...first.days] as { day: string; [key: string]: unknown }[];
        let cursor: unknown = first.next_day;
        while (cursor) {
            if (typeof cursor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cursor))
                throw new Error('Client 返回的活跃历史分页标识无效');
            const before = cursor;
            // A copied day proves coverage at this boundary; older days no longer need a remote read.
            if (oldDays.some(day => day.day === before)) {
                days.push(...oldDays.filter(day => day.day < before));
                break;
            }
            const page = await this.reader.read(accountId, before);
            if (!Array.isArray(page.days) || page.days.some(day => !day || typeof day !== 'object' || typeof day.day !== 'string' || day.day >= before))
                throw new Error('Client 返回的活跃历史分页无效');
            days.push(...page.days);
            if (page.next_day && (typeof page.next_day !== 'string' || page.next_day >= cursor))
                throw new Error('Client 返回的活跃历史分页未向前推进');
            cursor = page.next_day;
        }
        return { ...first, days, next_day: null };
    }
    /** Reads one account right now, after an operator command, so the next page load already shows the change. */
    async refresh(accountId: string): Promise<boolean> {
        const job = await this.store.claimSyncOne(accountId);
        if (!job) return false;
        try {
            const data = await this.readFullData(job.account_id);
            await this.store.saveData(job.account_id, job.claimed_at, data, deriveSummary(data));
            return true;
        } catch (error) {
            const gone = error instanceof UserDataGone;
            await this.store.failSync(job.account_id, gone ? 'Client 中不存在该账号' : error instanceof Error ? error.message.slice(0, 200) : '同步失败', !gone);
            return false;
        }
    }
    /** Returns how many accounts were stored. The first unreachable-Client failure ends the round instead of hammering it. */
    async tick(): Promise<number> {
        await this.store.requeueStale(this.staleHours, 100);
        const due = await this.store.claimSync(this.batch);
        const claimedAt = this.now();
        let stored = 0, stopped = false;
        const queue = [...due];
        const worker = async () => {
            // Unread accounts keep their claim lease and are claimed again after it expires; they are not marked failed.
            while (!stopped && this.now() - claimedAt <= ROUND_DEADLINE_MS) {
                const job = queue.shift();
                if (!job) return;
                try {
                    const data = await this.readFullData(job.account_id);
                    await this.store.saveData(job.account_id, job.claimed_at, data, deriveSummary(data));
                    stored++;
                } catch (error) {
                    const gone = error instanceof UserDataGone;
                    await this.store.failSync(job.account_id, gone ? 'Client 中不存在该账号' : error instanceof Error ? error.message.slice(0, 200) : '同步失败', !gone);
                    if (!gone) stopped = true;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.concurrency, due.length) }, worker));
        return stored;
    }
}
