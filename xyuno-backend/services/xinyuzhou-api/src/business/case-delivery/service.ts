import {CaseArchiveConflict, type CaseArchiveEvent} from '../../shared/case-archive.js';

import type {CaseDeliveryRepository, ClaimedCaseEvent} from '../ports/case-delivery.js';

export class CaseDelivery {
    constructor(private readonly repository: CaseDeliveryRepository,
        private readonly deliver: (event: CaseArchiveEvent) => Promise<void>) {}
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
    async resume() {
        const errors=[];
        for (const event of await this.repository.claim()) {
            try { await this.send(event); }
            catch(error) { errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors,'Case archive deliveries remain unresolved');
    }
}
