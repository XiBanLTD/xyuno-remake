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
/** A rule an operator publishes. Rates are decimal text: they reach the database as numerics. */
export interface NewRule {
    enabled: boolean;
    rate: string;
    cost: string;
    factor: string;
    exchange: number;
    minimum: number;
    settle_time: string;
}
export interface DayItem extends Record<string, unknown> {
    author_id: string;
    author: string | null;
    tenant_id: string;
    publication_id: string;
    title: string;
    micros: string;
    reversed: string;
}
/** One day as the operator sees it: per author and work, never per reader. A tenant operator sees only their tenant's authors. */
export interface DayView {
    total: number;
    items: DayItem[];
    net: string | null;
    estimated: string | null;
    valuation: string | null;
    issued: string | null;
    settled_at: string | null;
    day_version: number | null;
}
export interface BatchRow extends Record<string, unknown> {
    day: string;
    version: number;
    settled_at: string;
    unassigned: number | null;
    issued: string;
}
export type AdjustmentKind = 'retry' | 'reverse';
/** What a request froze when it was made; approving it carries out exactly this. */
export interface AdjustmentEvidence {
    reason: string;
    previous?: string;
    target?: string;
    title?: string;
    author_name?: string | null;
    micros?: string;
}
export interface AdjustmentRow extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    account_id: string;
    kind: AdjustmentKind;
    day: string;
    author_id: string | null;
    publication_id: string | null;
    evidence: AdjustmentEvidence;
    status: 'pending' | 'approved' | 'rejected';
    conclusion: 'approved' | 'rejected' | null;
    reason: string;
    reviewed_by: string | null;
    result: Record<string, unknown> | null;
    created_at: string;
    decided_at: string | null;
}
/** One author's work on one day, as the daily account has it. */
export interface DayWork extends Record<string, unknown> {
    title: string;
    micros: string;
    reversed: string;
    author_name: string | null;
    tenant_id: string;
}
/** What the operator's page needs on top of the settlement itself. */
export interface CreatorAdminRepository extends CreatorRevenueRepository {
    dayWork(day: string, author: string, publication: string): Promise<DayWork | undefined>;
    tenantExists(tenant: string): Promise<boolean>;
    hasOpenAdjustment(kind: AdjustmentKind, day: string, author: string | null, publication: string | null): Promise<boolean>;
    insertAdjustment(row: Pick<AdjustmentRow, 'id' | 'tenant_id' | 'account_id' | 'kind' | 'day' | 'author_id' | 'publication_id' | 'evidence'>): Promise<void>;
    lockAdjustment(id: string): Promise<AdjustmentRow | undefined>;
    decideAdjustment(id: string, status: 'approved' | 'rejected', reason: string, reviewer: string, result: Record<string, unknown> | null): Promise<void>;
    adjustments(tenant: string | null, limit: number): Promise<AdjustmentRow[]>;
    /** Tenants with active accounts: whom a request can be addressed to. */
    tenants(): Promise<{ id: string; total: number }[]>;
    latestRuleVersion(): Promise<number>;
    /** Appends a rule that takes effect tomorrow, Beijing time. */
    insertRule(rule: NewRule, actor: string): Promise<{ id: string; effective_day: string }>;
    rules(limit: number): Promise<(RevenueRule & { active: boolean })[]>;
    dayView(day: string, tenant: string | null, filter: string, offset: number): Promise<DayView>;
    batches(tenant: string | null, limit: number): Promise<BatchRow[]>;
}
