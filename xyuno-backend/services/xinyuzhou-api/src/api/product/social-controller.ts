import { productQuery } from './query.js';
import type { SocialContext, SocialAccount } from '../../business/ports/product-social.js';
export interface SocialRequest {
    account: SocialAccount;
    method: string;
    body: unknown;
    query?: URLSearchParams;
    params: string[];
}
export function socialInput(request: SocialRequest): SocialContext {
    return { account: request.account, method: request.method, operation: request.method === 'GET' ? 'read' : request.method === 'PATCH' ? 'update' : 'write', body: request.body, query: request.query === undefined ? undefined : productQuery(request.query), params: request.params };
}
