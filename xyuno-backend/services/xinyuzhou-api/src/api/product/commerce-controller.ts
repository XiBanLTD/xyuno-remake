import { productQuery } from './query.js';
import type { CommerceContext, CommerceAccount } from '../../business/ports/product-commerce.js';
export interface CommerceRequest {
    account: CommerceAccount;
    method: string;
    body: unknown;
    query?: URLSearchParams;
    params: string[];
}
export const commerceInput = (request: CommerceRequest): CommerceContext => ({ account: request.account, operation: request.method === 'GET' ? 'read' : 'write', body: request.body, query: request.query === undefined ? undefined : productQuery(request.query), params: request.params });
