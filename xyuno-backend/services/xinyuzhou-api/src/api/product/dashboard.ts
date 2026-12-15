import { dashboardRead, dashboardWrite } from '../../business/product/dashboard.js';
import type { DashboardActor, DashboardRepository } from '../../business/ports/product-dashboard.js';
export interface DashboardReadRequest {
    actor: DashboardActor;
    query: URLSearchParams;
    tenant: string | null;
}
export interface DashboardWriteRequest {
    actor: DashboardActor;
    body: Record<string, unknown>;
    tenant: string | null;
}
export class DashboardController {
    constructor(private readonly repository: DashboardRepository) { }
    read(input: DashboardReadRequest) { const query = Object.fromEntries(['range', 'from', 'to', 'tenant_id', 'kind', 'moderation_status', 'tag', 'author', 'push_q', 'view', 'push_page', 'push_limit', 'sort', 'error_code', 'feature', 'failure_page', 'failure_limit'].map(key => [key, input.query.get(key)])); return dashboardRead(this.repository, { ...input, query }); }
    write(input: DashboardWriteRequest) { return dashboardWrite(this.repository, input); }
}
