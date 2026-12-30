import { requireValue } from '../rules.js';
import type { CreatorRevenueRepository, CreatorRevenueUnit, Reversal, SettledDay } from '../ports/creator-revenue.js';
/**
 * Creator revenue (batch 5, F1). A day is settled by recomputing it from the ledger and posting the difference from what the day has
 * already posted, so running a day twice, or after a late charge, writes only what is new and never twice what is owed.
 */
export class CreatorRevenue {
    constructor(private readonly unit: CreatorRevenueUnit) { }
    /** For the one scheduler: the earliest due day without a batch, one day per call. Nothing to do is not an error. */
    settleNext(): Promise<SettledDay | undefined> {
        return this.unit.transaction(async scope => {
            await scope.lock();
            const day = await scope.nextDay();
            if (day) return this.settle(scope, day, 'system');
        });
    }
    /**
     * Settles `day` on the caller's transaction. With a `change` the day's reversal for one work is moved first, in the same step, so the
     * posting sees it. The day's rule decides whether anything is shared: a day under a rule that is off only gets its batch.
     */
    async settle(scope: CreatorRevenueRepository, day: string, actor: string, change: Reversal | null = null): Promise<SettledDay> {
        await scope.lock();
        const rule = await scope.dueRule(day);
        requireValue(rule, 'settlement_not_ready', '该日未启用分成或还未到结算时间。', 'conflict');
        const unassigned = rule.enabled ? await scope.postFacts(day, rule.version) : 0;
        let reversal = '0';
        if (change) {
            const moved = await scope.reverse(day, change);
            requireValue(moved !== undefined, 'invalid_reversal', '冲正金额超出核销额、未改变或记录已有更新。', 'conflict');
            reversal = moved;
        }
        const postings = await scope.postPacks(day, rule, actor, change, reversal);
        await scope.recordBatch(day, rule.version, unassigned, actor);
        return { id: day, postings, unassigned };
    }
}
