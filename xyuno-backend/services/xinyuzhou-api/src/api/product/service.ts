import type { ProductAccount, ProductSafety } from '../../business/ports/product-core.js';
import type { ProductDispatchRequest } from '../../business/ports/product-dispatch.js';
import type { UsageEvent } from '../../business/ports/product-dashboard.js';
import { BusinessError } from '../errors.js';
import { MutationError } from '../../business/idempotency/mutation.js';
import { asHttpFailure } from '../failures.js';
import { featureForPath, usageSource } from './usage.js';
export interface ProductRoute {
    methods: string[];
    pattern: RegExp;
    method: string;
}
export interface ProductRequest {
    account: ProductAccount;
    method: string;
    path: string;
    url?: URL;
    body?: Record<string, unknown>;
    requestId?: unknown;
}
export interface ProductContext extends ProductRequest {
    body: Record<string, unknown>;
    params: string[];
    query: URLSearchParams;
    safety?: ProductSafety;
}
export interface ProductControllerDependencies {
    execute(request: ProductDispatchRequest, selected: string, context: ProductContext): Promise<unknown>;
    usage(event: UsageEvent): Promise<void>;
}
const normalize = (path: string) => path.replace(/^\/api\/v1(?=\/)/, '').replace(/\/$/, '') || '/';
export class ProductController {
    constructor(private readonly routes: ProductRoute[], private readonly dependencies: ProductControllerDependencies) { }
    enforcesRequestAccess(method: string, rawPath: string) { const path = normalize(rawPath); return (method === 'POST' && path === '/account/activity') || (method === 'POST' && path === '/account/deactivation') || (method === 'GET' && this.routes.some(r => r.methods.includes(method) && r.pattern.test(path))); }
    async handle({ account, method, path: rawPath, url, body = {}, requestId }: ProductRequest): Promise<unknown> {
        const path = normalize(rawPath), heartbeat = path === '/account/activity' && method === 'POST';
        const selected = heartbeat ? undefined : this.routes.find(r => r.methods.includes(method) && r.pattern.test(path));
        if (!heartbeat && !selected)
            return undefined;
        const context: ProductContext = { account, method, path, body, requestId, params: selected ? selected.pattern.exec(path)!.slice(1) : [], query: url?.searchParams || new URL('http://local' + path).searchParams };
        const request: ProductDispatchRequest = { account, heartbeat, eventHint: heartbeat && body.active === true && context.query.get('social_hint') === '1' && !!account.grants?.includes('history:read'), read: method === 'GET', directRead: ['catalogWorks', 'catalogTags', 'catalogStatus', 'threads', 'workInteraction'].includes(selected?.method || ''), snapshot: selected?.method === 'workView', library: path.startsWith('/library/'), accessKind: path.startsWith('/support/') ? 'support' : method !== 'GET' && /^\/(social|commerce|growth)\//.test(path) ? path.startsWith('/social/') ? 'social' : 'commerce' : 'read', requestId, fingerprint: { method, path, body } };
        const feature = heartbeat ? null : featureForPath(path, method), started = performance.now();
        let failure: unknown;
        try {
            const result = await this.dependencies.execute(request, selected?.method || '', context);
            if (result && typeof result === 'object' && '_error' in result && result._error) {
                const error = result._error as {
                    status: number;
                    code: string;
                    message: string;
                };
                throw new BusinessError(error.status, error.code, error.message);
            }
            return result;
        }
        catch (error) {
            failure = error;
            if (error instanceof MutationError)
                throw new BusinessError(error.code === 'idempotency_conflict' ? 409 : 400, error.code, error.message);
            throw asHttpFailure(error);
        }
        finally {
            if (feature) {
                const code = failure && typeof failure === 'object' && 'code' in failure ? failure.code : undefined;
                await this.dependencies.usage({ account, feature, source: usageSource(path), result: failure ? (code === 'cancelled' ? 'cancelled' : 'failure') : 'success', duration_ms: performance.now() - started, error_code: code || '', publication_id: /^\/catalog\/works\/([^/]+)/.exec(path)?.[1] || null });
            }
        }
    }
}
