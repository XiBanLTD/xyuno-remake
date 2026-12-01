import type { TokenUsage } from '../inference/token-usage.js';
import type { ProviderRow, ModelRoute, ResolvedRoute, Execution } from './inference.js';
type Empty = Record<string, unknown>;
export interface ModelsRepository {
    configurations(values: [], provider: boolean): Promise<{ rows: (ProviderRow | ModelRoute)[] }>;
    lockConfiguration(values: [p1: string], provider: boolean): Promise<{ rows: (ProviderRow | ModelRoute)[] }>;
    saveProvider(values: [p1: string, p2: string, p3: string, p4: string, p5: boolean, p6: number]): Promise<{
        rows: (ProviderRow)[];
    }>;
    lockModel(values: [p1: string]): Promise<{
        rows: (Empty)[];
    }>;
    providerExists(values: [p1: string]): Promise<{
        rows: ({
            id: string;
        })[];
    }>;
    modelExists(values: [p1: string]): Promise<{
        rows: ({
            id: string;
        })[];
    }>;
    saveModel(values: [p1: string, p2: string, p3: string, p4: number, p5: number, p6: string, p7: string[], p8: string[], p9: boolean]): Promise<{
        rows: (ModelRoute)[];
    }>;
    available(values: [p1: string | undefined, p2: string]): Promise<{
        rows: (ModelRoute)[];
    }>;
    resolve(values: [p1: unknown, p2: string | undefined, p3: string]): Promise<{
        rows: (ResolvedRoute)[];
    }>;
}
export interface ModelsUnit {
    repository: ModelsRepository;
    transaction<T>(run: (repository: ModelsRepository) => Promise<T>): Promise<T>;
}
export interface ProviderLeasesRepository {
    lockProvider(values: [p1: string]): Promise<{ rows: Pick<ProviderRow,'enabled'|'revision'|'concurrency_limit'>[] }>;
    lockExecution(values: [p1: string, p2: string]): Promise<{
        rows: ({
            status: string;
        })[];
    }>;
    expire(values: [p1: string, p2: string, p3: string]): Promise<{
        rows: (Empty)[];
    }>;
    hasLease(values: [p1: string, p2: string]): Promise<{
        rows: (Empty)[];
    }>;
    used(values: [p1: string]): Promise<{
        rows: ({
            n: string;
        })[];
    }>;
    insert(values: [p1: string, p2: string, p3: string, p4: string, p5: number]): Promise<{
        rows: (Empty)[];
    }>;
    renew(values: [p1: string, p2: string, p3: string, p4: number]): Promise<{
        rows: ({
            owner: string;
        })[];
    }>;
    submit(values: [p1: string, p2: string, upstreamModel?: string]): Promise<{
        rows: ({
            request_id: string;
        })[];
    }>;
    release(values: [p1: string, p2: string, p3: string]): Promise<{
        rows: (Empty)[];
    }>;
    releaseCompleted(values: [p1: string, p2: string]): Promise<{
        rows: (Empty)[];
    }>;
}
export interface ProviderLeasesUnit {
    repository: ProviderLeasesRepository;
    transaction<T>(run: (repository: ProviderLeasesRepository) => Promise<T>): Promise<T>;
}
export interface ProviderExecutionsRepository {
    observeGatewayUsage(accountId: string, requestId: string, usage: TokenUsage): Promise<void>;
    prepare(values: [p1: string, p2: string | undefined, p3: string, p4: string, p5: string, p6: string]): Promise<{
        rows: (Empty)[];
    }>;
    execution(values: [p1: string, p2: string | undefined]): Promise<{
        rows: (Execution)[];
    }>;
    complete(values: [p1: string, p2: string | undefined]): Promise<{
        rows: (Empty)[];
    }>;
    saveResponse(values: [p1: string, p2: string | undefined, p3: string, usage: TokenUsage | null, supplierRequestId?: string | null, supplierResponseId?: string | null]): Promise<{
        rows: (Empty)[];
    }>;
    fail(values: [p1: string, p2: string | undefined, p3: string, observedUsage: TokenUsage | null, supplierRequestId?: string | null, supplierResponseId?: string | null]): Promise<{
        rows: (Empty)[];
    }>;
    exists(values: [p1: string, p2: string | undefined]): Promise<{
        rows: (Empty)[];
    }>;
}
export interface ProviderExecutionsUnit {
    repository: ProviderExecutionsRepository;
    transaction<T>(run: (repository: ProviderExecutionsRepository) => Promise<T>): Promise<T>;
}
