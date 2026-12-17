export interface StatisticsFilter {
    pricingRef?: string; priceRevision?: string; modelVersion?: string;
    tenant: string | null; account: string | null; user: string; model: string; channel: string;
    purpose: string; status: string; request: string; from: string; to: string;
}
export const rankingColumns = ['total_tokens','total_bytes','asset_bytes','message_count','work_count','request_count','tokens_per_request','coverage_pct','last_request_at','input_tokens','output_tokens'] as const;
export type RankingColumn = typeof rankingColumns[number];
export interface StatisticsRepository {
    modelSummary(filter: StatisticsFilter): Promise<Record<string, unknown>>;
    contentSummary(filter: StatisticsFilter): Promise<Record<string, unknown>>;
    userRanking(filter: StatisticsFilter, sort: RankingColumn, limit: number, offset: number, direction?: "asc" | "desc"): Promise<{
        items: Record<string, unknown>[]; fingerprint: string; ready: boolean; more: boolean; total?: number;
    }>;
}
