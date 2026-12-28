import { ProductAccountsService } from '../../business/product/accounts.js';
import { methodNotAllowed } from '../../business/rules.js';
export interface AccountsReadRequest {
    actor?: {role?:string};
    parts: string[];
    query: URLSearchParams;
    tenant: unknown;
}
export interface AccountsWriteRequest {
    actor: {
        id: string;
        role?: string;
        riskSourceVerified?: boolean;
    };
    parts: string[];
    body: unknown;
    tenant: unknown;
    method: string;
}
export class ProductAccountsController {
    constructor(private readonly service: ProductAccountsService) { }
    read({ parts, query, tenant, actor }: AccountsReadRequest) { return this.service.read({ actor, operation: parts[1] === 'export' ? 'export' : parts[1] && parts[2] === 'summary' ? 'summary' : parts[1] ? 'detail' : 'list', accountId: parts[1], tenant, query: { status: query.get('status'), sources: query.get('sources'), q: query.get('q'), missing: query.get('missing'), beta: query.get('beta'), before: query.get('before'), limit: query.get('limit'), page: query.get('page'), cursor: query.get('cursor'), sort: query.get('sort') } }); }
    write({ actor, parts, body, tenant, method }: AccountsWriteRequest) {
        const operation = parts[1] === 'batch-suspend' ? 'batch-suspend' : method === 'DELETE' ? 'delete' : 'patch';
        // Q13/D3: a wrong method is 405 method_not_allowed (it was 400 invalid_method); HTTP requests are already refused by the entry table.
        if (operation === 'batch-suspend' && method !== 'POST') methodNotAllowed(['POST'], '批量停用需要 POST。');
        if (operation === 'patch' && method !== 'PATCH') methodNotAllowed(['PATCH', 'DELETE'], '账号更新需要 PATCH。');
        return this.service.write({ operation, accountId: parts[1], actor, body, tenant });
    }
}
