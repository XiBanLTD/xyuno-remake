export interface StatisticsFilter {
    tenant: string | null; account: string | null; user: string; model: string; channel: string;
    purpose: string; status: string; request: string; from: string; to: string;
}
export const rankingColumns = ['total_tokens','total_bytes','asset_bytes','message_count','work_count'] as const;
export type RankingColumn = typeof rankingColumns[number];
export interface StatisticsRepository {
    modelSummary(filter: StatisticsFilter): Promise<Record<string, unknown>>;
    contentSummary(filter: StatisticsFilter): Promise<Record<string, unknown>>;
    userRanking(filter: StatisticsFilter, sort: RankingColumn, limit: number, offset: number): Promise<{
        items: Record<string, unknown>[]; fingerprint: string; ready: boolean; more: boolean; total?: number;
    }>;
}
