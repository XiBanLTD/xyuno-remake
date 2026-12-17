export interface ModelSignalAggregate extends Record<string, unknown> { model: string; total: number; failures: number; timeout_count: number; rate_limited_count: number; fault_count: number }
export interface ModelSignalRepository { aggregate(tenantId: string): Promise<ModelSignalAggregate[]> }
