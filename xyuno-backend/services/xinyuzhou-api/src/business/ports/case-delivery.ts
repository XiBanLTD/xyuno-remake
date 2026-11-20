import type { CaseArchiveEvent } from '../../shared/case-archive.js';

export interface CaseDeliveryRepository {
    pending(operation: string): Promise<CaseArchiveEvent[]>;
    claim(): Promise<CaseArchiveEvent[]>;
    block(version: string): Promise<void>;
    acknowledge(version: string): Promise<void>;
}

