import type { UserData } from '../ports/user-summaries.js';
import { requireValue } from '../rules.js';
export interface DiscoveredAccount extends UserData { id: string }
export interface AccountDiscoveryReader { list(cursor: string): Promise<{ items: DiscoveredAccount[]; next_cursor: string | null }> }
export interface AccountDiscoveryStore {
    discoveryCursor(source: string): Promise<string>;
    saveDiscoveryCursor(source: string, cursor: string): Promise<void>;
    observeAccount(account: DiscoveredAccount): Promise<void>;
}
/** Each bounded page is replayable. Advance the durable cursor only after every observation is queued.
 * A finished sweep starts again at the newest accounts; inserts during a sweep are picked up next round.
 * Absence from a page is never a deletion: the Client retains deactivated accounts and its detail is authoritative.
 */
export class AccountDiscovery {
    constructor(private readonly source: string, private readonly store: AccountDiscoveryStore, private readonly reader: AccountDiscoveryReader) {}
    async tick() {
        const cursor = await this.store.discoveryCursor(this.source);
        const page = await this.reader.list(cursor);
        requireValue(page.next_cursor === null || page.next_cursor !== cursor, 'invalid_account_page', '账号发现游标未前进。', 'upstream');
        for (const account of page.items) await this.store.observeAccount(account);
        await this.store.saveDiscoveryCursor(this.source, page.next_cursor || '');
        return page.items.length;
    }
}
