import type { UserData } from './user-summaries.js';

export interface DiscoveredAccount extends UserData { id: string }
export interface AccountDiscoveryReader { list(cursor: string): Promise<{ items: DiscoveredAccount[]; next_cursor: string | null }> }
export interface AccountDiscoveryStore {
    discoveryCursor(source: string): Promise<string>;
    saveDiscoveryCursor(source: string, cursor: string): Promise<void>;
    observeAccount(account: DiscoveredAccount): Promise<void>;
}
