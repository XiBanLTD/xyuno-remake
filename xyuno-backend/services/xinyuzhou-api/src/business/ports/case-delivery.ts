import type { CaseArchiveEvent } from '../../shared/case-archive.js';

export interface ClaimedCaseEvent {
    event: CaseArchiveEvent;
    generation: string;
}

export interface CaseDeliveryRepository {
    pending(operation: string): Promise<CaseArchiveEvent[]>;
    claim(limit?: number): Promise<ClaimedCaseEvent[]>;
    claimForConfirmation(version: string): Promise<ClaimedCaseEvent | undefined>;
    block(version: string, generation: string): Promise<boolean>;
    acknowledge(version: string, generation: string): Promise<boolean>;
}

