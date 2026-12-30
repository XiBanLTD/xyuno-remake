import type { Database } from '../data/database.js';
import { PgCreatorRevenueUnit } from '../data/repositories/creator-revenue.js';
import { CreatorRevenue } from '../business/creators/revenue.js';
/**
 * The daily creator settlement for the one scheduler (batch 5). Each call settles the earliest due day without a batch; the next
 * minute's call takes the next one. A failure is logged by name and tried again on the next call: the day's batch and its postings
 * are one transaction, so nothing half-written is left behind.
 */
export function createCreatorRevenue(db: Database, billingSchema: string) {
    const revenue = new CreatorRevenue(new PgCreatorRevenueUnit(db, billingSchema));
    return {
        revenue,
        async settleNext() {
            try { return await revenue.settleNext(); }
            catch (error) { console.error('creator_revenue_settlement_failed', error instanceof Error ? error.name : 'unknown'); }
        },
    };
}
