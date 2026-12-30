/** Batch 5 (F1): creator revenue. What other readers spend on a published work is shared with its author, once a day, as battery packs. */
export interface RevenueRule extends Record<string, unknown> {
    version: number;
    enabled: boolean;
    /** Percent, six decimals. Kept as text: the settlement multiplies it in the database, never as a JavaScript number. */
    rate: string;
    cost: string;
    factor: string;
    exchange: number;
    minimum: number;
    /** Beijing time, HH:MM. */
    settle_time: string;
    effective_day: string;
}
/** A correction of one work's day: the reversed amount goes from `previous` to `target` (micro-credits, as text). */
export interface Reversal {
    author: string;
    publication: string;
    target: string;
    previous: string;
    reason: string;
}
export interface SettledDay {
    id: string;
    postings: number;
    unassigned: number;
}
/** What a day's settlement needs of the database. Every method runs on the caller's transaction. */
export interface CreatorRevenueRepository {
    /** The one lock that serialises the automatic settlement, a supplement and a reversal. */
    lock(): Promise<void>;
    /** The Beijing calendar date today. */
    today(): Promise<string>;
    /** The rule in force on `day`, when the day's settlement time has passed. */
    dueRule(day: string): Promise<RevenueRule | undefined>;
    /** The earliest day since the first rule that has no batch and is due. */
    nextDay(): Promise<string | undefined>;
    /** Writes the day's per-work totals from the ledger; returns how many charges had an author but no eligible publication. */
    postFacts(day: string, version: number): Promise<number>;
    /** Moves one work's reversed amount; the difference in micro-credits, or undefined when `previous` is stale or `target` is out of range. */
    reverse(day: string, change: Reversal): Promise<string | undefined>;
    /** Posts each author's day total minus what has been posted for the day. Returns the number of entries written. */
    postPacks(day: string, rule: RevenueRule, actor: string, change: Reversal | null, reversal: string): Promise<number>;
    recordBatch(day: string, version: number, unassigned: number, actor: string): Promise<void>;
}
export interface CreatorRevenueUnit {
    read: CreatorRevenueRepository;
    transaction<T>(run: (scope: CreatorRevenueRepository) => Promise<T>): Promise<T>;
}
