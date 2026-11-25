import type { AccountStatsChange, AccountSummaryChange } from '../../shared/ingest.js';
import type { UserSummaryStore } from '../ports/user-summaries.js';
/** One account of the Client's own list, in the shape that list returns. */
export type ClientAccount = Record<string, unknown>;
export interface ClientAccountPages { page(cursor: string | null): Promise<{ items: ClientAccount[]; next_cursor: string | null }> }
export interface ImportResult { pages: number; imported: number; skipped_pushed: number; skipped_incomplete: number; stats_applied: number }
const text = (value: unknown, max: number) => typeof value === 'string' && value && value.length <= max && !value.includes('\0') ? value : null;
const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const digits = (value: unknown) => {
    const raw = typeof value === 'number' ? (Number.isSafeInteger(value) && value >= 0 ? String(Math.floor(value)) : '') : typeof value === 'string' ? value : '';
    return /^\d{1,18}$/.test(raw) ? raw : null;
};
/** An account the Client lists, as the summary and the statistics Admin would have received by push. */
export function importedChange(account: ClientAccount): { summary: AccountSummaryChange; stats: AccountStatsChange } | undefined {
    const id = text(account.id, 160), tenant = text(account.tenant_id, 160), status = text(account.product_status, 40), created = time(account.created_at);
    if (!id || !tenant || !status || !created) return undefined;
    const display = account.display && typeof account.display === 'object' ? account.display as Record<string, unknown> : {};
    const revision = account.revision;
    return {
        summary: { account_id: id, revision: null, deleted: false, values: {
            tenant_id: tenant, status, created_at: created, display_name: text(display.name, 200), registration_source: text(account.registration_source, 40),
            xiaohongshu_id: text(account.xiaohongshu_id, 40), is_beta: typeof account.is_beta === 'boolean' ? account.is_beta : null,
            suspension_reason: text(account.suspension_reason, 500),
            account_revision: Number.isInteger(revision) && (revision as number) >= 0 && (revision as number) <= 2147483647 ? revision as number : null } },
        // Revision 0 never replaces statistics the Client has pushed since.
        stats: { account_id: id, revision: 0n, values: { online_ms: digits(account.online_ms), last_active_at: time(account.last_active_at), used_data_bytes: digits(account.used_data_bytes) } },
    };
}
/** Copies the Client's existing accounts into the local data once, so the lists are not empty until each user next changes. */
export class UserImport {
    constructor(private readonly store: UserSummaryStore, private readonly source: ClientAccountPages) {}
    async run(): Promise<ImportResult> {
        const result: ImportResult = { pages: 0, imported: 0, skipped_pushed: 0, skipped_incomplete: 0, stats_applied: 0 };
        for (let cursor: string | null = null; ;) {
            const page = await this.source.page(cursor);
            result.pages++;
            for (const account of page.items) {
                const change = importedChange(account);
                if (!change) { result.skipped_incomplete++; continue; }
                // A summary the Client already pushed is newer than this list, so it stays.
                const known = await this.store.get(change.summary.account_id);
                if (known && known.revision !== null) { result.skipped_pushed++; continue; }
                await this.store.apply(change.summary);
                result.imported++;
                if ((await this.store.applyStats(change.stats)) === 'accepted') result.stats_applied++;
            }
            if (!page.next_cursor) return result;
            cursor = page.next_cursor;
        }
    }
}
