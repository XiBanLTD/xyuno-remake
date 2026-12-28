export interface DashboardActor {
    id: string;
    role: string;
    permissions?: unknown;
    capabilities?: unknown;
}
export type DashboardQuery = Record<string, string | null>;
export interface DashboardRange {
    value: string;
    from: Date;
    to: Date;
}
export interface DashboardFilters {
    scope: string | null;
    tenant?: string;
    kind?: string;
    moderation?: string;
    tag?: string;
    author?: string;
    workName?: string;
}
export type RangeArgs = [
    scope: string | null,
    from: Date,
    to: Date
];
export interface UsageEvent {
    feature?: string;
    duration_ms?: unknown;
    result?: string;
    source?: string;
    error_code?: unknown;
    account?: {
        id?: string;
        tenant_id?: string;
    } | null;
    publication_id?: unknown;
}
export interface OnlineRow extends Record<string, unknown> {
    captured_at: Date;
    logged_in_count: number;
    guest_count: number;
    active_sessions: number;
    running_tasks: number | null;
    voice_playing: number;
}
export interface WorkMetricRow extends Record<string, unknown> {
    id: string;
    author_id: string;
    author_label: string;
    categories: string[];
    name: string;
    kind: string;
    published_at: Date | null;
    read_count: string | number;
    conversation_turns: number;
    likes: number;
    collections: number;
    multiplier_bps: number;
    weight_expires_at: Date | null;
}
export interface CardMetricRow extends Record<string, unknown> {
    id: string;
    name: string;
    kind: string;
    views: number;
    uses: number;
}
export interface KpiDailyRow extends Record<string, unknown> {
    day: string;
    average_online_minutes: number | null;
    dau: number;
    new_users: number;
    d1_retention: number | null;
    active_works: number;
    feature_calls: number;
}
export interface WorkSource extends Record<string, unknown> {
    publication_id: string;
    source: string;
    count: number;
}
export interface WeightAudit extends Record<string, unknown> {
    publication_id: string;
    action: string;
    old_multiplier_bps: number;
    new_multiplier_bps: number;
    reason: string;
    created_at: Date;
    actor_id: string;
}
export interface WorkTrend extends Record<string, unknown> {
    publication_id: string;
    day: string;
    conversation_turns: number;
    likes: number;
    collections: number;
}
export interface FeatureStat extends Record<string, unknown> {
    feature: string;
    calls: number;
    users: number;
    successes: number;
    failures: number;
    cancelled: number;
    average_ms: number;
}
export interface ActivityMetric extends Record<string, unknown> {
    day: string;
    dau?: number;
    wau?: number;
    mau?: number;
}
export interface Cohort extends Record<string, unknown> {
    cohort: string;
    registered: number;
    d1: number;
    d3: number;
    d7: number;
    d14: number;
    d30: number;
}
export interface DashboardRepository {
    failureDetails(values: RangeArgs, code: string, feature: string | null, limit: number, offset: number): Promise<{items: Record<string, unknown>[]; total: number}>;
    kpiDaily(input: DashboardFilters, from: Date, to: Date): Promise<{rows: KpiDailyRow[]}>;
    recordUsage(values: [
        id: string,
        accountId: string | null,
        tenant: string | null,
        feature: string,
        source: string,
        result: string,
        duration: number,
        errorCode: string,
        publicationId: unknown
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    latestScopedSamples(values: RangeArgs): Promise<OnlineRow[]>;
    onlineSeries(values: RangeArgs): Promise<{
        rows: OnlineRow[];
    }>;
    workRows(input: DashboardFilters, status: string, from: Date, to: Date): Promise<{
        rows: WorkMetricRow[];
    }>;
    cardRows(input: DashboardFilters, from: Date, to: Date): Promise<{rows: CardMetricRow[]}>;
    workSources(values: [
        ids: string[],
        scope: string | null
    ]): Promise<{
        rows: WorkSource[];
    }>;
    weightAuditsForWorks(values: [
        ids: string[]
    ]): Promise<{
        rows: WeightAudit[];
    }>;
    workTrends(values: [
        ids: string[]
    ]): Promise<{
        rows: WorkTrend[];
    }>;
    onlineAggregates(values: RangeArgs): Promise<{
        rows: {
            online_peak: number;
            online_average: string;
            active_sessions: string;
        }[];
    }>;
    userAggregates(values: RangeArgs): Promise<{
        rows: {
            new_users: number;
            dau: number;
            active_accounts: number;
        }[];
    }>;
    usageAggregates(values: RangeArgs): Promise<{
        rows: {
            calls: number;
            successes: number;
        }[];
    }>;
    durationAggregates(values: RangeArgs): Promise<{
        rows: {
            zero_one: number;
            one_five: number;
            five_fifteen: number;
            over_fifteen: number;
            users: number;
            total_ms: string;
        }[];
    }>;
    topFeatures(values: RangeArgs): Promise<{
        rows: {
            feature: string;
            calls: number;
            users: number;
        }[];
    }>;
    funnelAccounts(values: RangeArgs): Promise<{
        rows: {
            registered: number;
            active: number;
        }[];
    }>;
    topErrors(values: RangeArgs, codes: string[]): Promise<{
        rows: {
            error_code: string;
            count: number;
        }[];
    }>;
    retention(values: RangeArgs): Promise<{
        rows: {
            registered: number;
            retained: number;
        }[];
    }>;
    startedConversations(values: RangeArgs): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    finishedConversations(values: RangeArgs): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    taskStatuses(values: RangeArgs): Promise<{
        rows: {
            status: string;
            count: number;
        }[];
    }>;
    latencies(values: RangeArgs): Promise<{
        rows: {
            feature: string;
            average_ms: number;
            p95_ms: number;
        }[];
    }>;
    errors(values: RangeArgs, codes: string[]): Promise<{
        rows: {
            error_code: string;
            count: number;
        }[];
    }>;
    featureStats(values: RangeArgs): Promise<{
        rows: FeatureStat[];
    }>;
    featureTrends(values: RangeArgs, bucket: 'hour' | 'day' | 'week'): Promise<{
        rows: {
            bucket: Date;
            feature: string;
            calls: number;
        }[];
    }>;
    featureHeat(values: RangeArgs): Promise<{
        rows: {
            hour: number;
            feature: string;
            calls: number;
        }[];
    }>;
    featureErrors(values: RangeArgs, codes: string[]): Promise<{
        rows: {
            feature: string;
            error_code: string;
            count: number;
        }[];
    }>;
    activitySeries(values: RangeArgs, metric: 'dau' | 'wau' | 'mau', days: number): Promise<{
        rows: ActivityMetric[];
    }>;
    registrationSources(values: RangeArgs): Promise<{
        rows: {
            source: string;
            count: number;
        }[];
    }>;
    cohorts(values: RangeArgs): Promise<{
        rows: Cohort[];
    }>;
    segments(values: [
        scope: string | null
    ]): Promise<{
        rows: {
            segment: string;
            count: number;
        }[];
    }>;
    recentWeightAudits(values: [
        scope: string | null,
        limit?: number
    ]): Promise<{
        rows: WeightAudit[];
    }>;
    lockPublication(values: [
        id: string,
        tenant: string | null
    ]): Promise<{
        rows: {
            id: string;
            account_id: string;
            tenant_id: string;
        }[];
    }>;
    recentBoost(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockWeight(values: [
        id: string
    ]): Promise<{
        rows: {
            multiplier_bps: number;
        }[];
    }>;
    saveWeight(values: [
        id: string,
        tenant: string,
        multiplier: number,
        expiresAt: Date | null,
        reason: string,
        actor: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    auditWeight(values: [
        id: string,
        actor: string,
        tenant: string,
        publication: string,
        action: string,
        old: number,
        multiplier: number,
        reason: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
}
