import {CaseArchiveConflict, type CaseArchiveEvent} from '../../shared/case-archive.js';

import type {CaseDeliveryRepository} from '../ports/case-delivery.js';

export class CaseDelivery {
    constructor(private readonly repository: CaseDeliveryRepository,
        private readonly deliver: (event: CaseArchiveEvent) => Promise<void>) {}
    private async send(event: CaseArchiveEvent) {
        try { await this.deliver(event); }
        catch(error) {
            if(error instanceof CaseArchiveConflict) await this.repository.block(event.version);
            throw error;
        }
        await this.repository.acknowledge(event.version);
    }
    async confirm(operation: string) {
        for (const event of await this.repository.pending(operation)) await this.send(event);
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
