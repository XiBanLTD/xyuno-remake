/**
 * Batch 5 (F2): what a creator sees of their own works. Counts and amounts only: no reader's account, no conversation, no message, no work text.
 * Every shape below is the whole of what the API returns.
 */
export interface CenterWork {
    publication_id: string;
    title: string;
    /** Battery packs the work earned in the range, two decimals. */
    packs: string;
}
export interface CenterEntry {
    id: string;
    day: string;
    kind: string;
    delta: string;
    created_at: string;
}
export interface CenterSummary {
    packs: string | null;
    works: CenterWork[] | null;
    turns: string | null;
    rooms: number;
    fans: number;
    collections: number;
    yesterday: string | null;
    settled: boolean;
    earned: string | null;
    estimate: string | null;
    rate: string;
    factor: string;
    enabled: boolean;
    settle_time: string;
}
export interface AnalysisWork {
    name: string;
    read_count: string;
    today: string;
}
export interface AnalysisDay {
    d: string;
    visits: number;
    turns: number;
    rooms: number;
}
export interface AnalysisStats {
    visitors: number | null;
    senders: number;
    traced: number;
    starters: number;
    daily: AnalysisDay[];
}
export interface CreatorCenterRepository {
    approved(account: string): Promise<boolean>;
    /** The Beijing calendar date today and the first day of the range. */
    range(range: 'today' | '30d' | 'year'): Promise<{ today: string; start: string }>;
    summary(account: string, today: string, start: string): Promise<CenterSummary>;
    entries(account: string, limit: number, offset: number): Promise<CenterEntry[]>;
    /** The creator's own approved, visible work; nothing for anyone else's. */
    work(publication: string, account: string): Promise<AnalysisWork | undefined>;
    stats(publication: string, account: string, start: string, end: string): Promise<AnalysisStats>;
}
