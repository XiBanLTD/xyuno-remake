import {CaseArchiveConflict, type CaseArchiveEvent} from '../../shared/case-archive.js';

import type {CaseDeliveryRepository, ClaimedCaseEvent} from '../ports/case-delivery.js';

export interface CaseDeliveryOptions {
    batch: number;
    concurrency: number;
    now?: () => number;
}
const TRIGGER_LIMIT_MS = 10_000;
const SEND_DEADLINE_MS = 20_000;
const byVersion = (a: ClaimedCaseEvent, b: ClaimedCaseEvent) => {
    const left = BigInt(a.event.version), right = BigInt(b.event.version);
    return left < right ? -1 : left > right ? 1 : 0;
};
/** Groups by domain and case; Map order is the claim order of each group's first event. */
function groupByCase(claimed: ClaimedCaseEvent[]) {
    const groups = new Map<string, ClaimedCaseEvent[]>();
    for (const item of claimed) {
        const key = `${item.event.domain}\0${item.event.case_id}`;
        const group = groups.get(key);
        if (group) group.push(item); else groups.set(key, [item]);
    }
    return [...groups.values()].map(group => group.sort(byVersion));
}
export class CaseDelivery {
    private readonly batch: number;
    private readonly concurrency: number;
    private readonly now: () => number;
    constructor(private readonly repository: CaseDeliveryRepository,
        private readonly deliver: (event: CaseArchiveEvent) => Promise<void>,
        {batch, concurrency, now}: CaseDeliveryOptions = {batch: 8, concurrency: 1}) {
        this.batch = batch;
        this.concurrency = concurrency;
        this.now = now ?? Date.now;
    }
    private async send({event, generation}: ClaimedCaseEvent) {
        try { await this.deliver(event); }
        catch(error) {
            if(error instanceof CaseArchiveConflict) await this.repository.block(event.version, generation);
            throw error;
        }
        await this.repository.acknowledge(event.version, generation);
    }
    async confirm(operation: string) {
        for (const {version} of await this.repository.pending(operation)) {
            const claimed = await this.repository.claimForConfirmation(version);
            if (claimed) await this.send(claimed);
        }
    }
    /** Groups are sent concurrently, events inside a group strictly in version order. */
    private async sendGroups(groups: ClaimedCaseEvent[][], claimedAt: number) {
        const errors: unknown[] = [];
        let next = 0;
        const worker = async () => {
            while (next < groups.length) {
                for (const event of groups[next++]) {
                    if (this.now() - claimedAt > SEND_DEADLINE_MS) continue;
                    try { await this.send(event); }
                    catch(error) { errors.push(error); }
                }
            }
        };
        await Promise.all(Array.from({length: Math.min(this.concurrency, groups.length)}, worker));
        return errors;
    }
    async resume() {
        const started = this.now();
        const errors: unknown[] = [];
        for (;;) {
            const claimed = await this.repository.claim(this.batch);
            const failed = await this.sendGroups(groupByCase(claimed), this.now());
            errors.push(...failed);
            if (failed.length || claimed.length < this.batch || this.now() - started > TRIGGER_LIMIT_MS) break;
        }
        if (errors.length) throw new AggregateError(errors,'Case archive deliveries remain unresolved');
    }
}
