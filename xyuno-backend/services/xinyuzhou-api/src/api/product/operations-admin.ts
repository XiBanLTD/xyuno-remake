import {accountCreditGrantPath} from '../../business/product/account-credit-grant.js';
import type { AdminHandleRequest, AdminQuery } from '../../business/ports/product-operations-admin.js';
import { select, when } from '../route-table.js';
import { adminRoute } from './admin-operation-routes.js';
export interface LegacyAdminRequest extends Omit<AdminHandleRequest, 'query' | 'route'> {
    url?: URL;
}
export function adminQuery(query: URLSearchParams): AdminQuery { const result: Record<string, string> = {}; for (const key of query.keys())
    result[key] = query.get(key)!; return result; }
export function adminSearch(query: AdminQuery): URLSearchParams { const result = new URLSearchParams(); for (const [key, value] of Object.entries(query))
    if (value !== null)
        result.set(key, value); return result; }
const readPaths = /^\/(?:(overview|reviews|publications|creators|reports|tickets|withdrawals|activities|catalog|accounts|participations|earnings|prices|billing|invite-policy|dashboard)(\/[^/]+){0,2}|data-statistics\/(overview|users|trends)|model-usage(?:\/summary)?|tickets\/[^/]+\/assets\/[^/]+)$/;
const writePaths = /^\/(publications\/[^/]+\/takedown|reviews\/[^/]+\/decision|creators\/[^/]+\/decision|reports\/[^/]+\/resolve|tickets\/[^/]+\/(?:messages|decision|ensure-review)|withdrawals\/[^/]+\/decision|participations\/[^/]+\/decision|earnings\/[^/]+\/settle|activities(?:\/[^/]+)?|catalog(?:\/[^/]+)?|prices|invite-policy|accounts\/[^/]+|dashboard\/(?:push-weights|settings))$/;
const cdkRead = /^\/cdk(?:\/export|\/[^/]+\/claims)?$/, cdkRevoke = /^\/cdk\/[^/]+\/revoke$/;
const creditOrderPath = /^\/internal\/v1\/credit-grant-orders\/(?:execute|receipt)$/;
const removableAccountPath = /^\/accounts\/(?!batch-suspend$|create$|export$)[^/]+$/;
interface Admission {
    input: LegacyAdminRequest;
    /** The path with the `/admin/v1/product` prefix and one trailing slash removed. */
    path: string;
}
const withQuery = ({ input, path }: Admission): AdminHandleRequest => ({ ...input, path, query: adminQuery(input.url?.searchParams || new URLSearchParams()), route: adminRoute(input.method, path) });
const withoutQuery = ({ input, path }: Admission): AdminHandleRequest => ({ ...input, path, query: {}, route: adminRoute(input.method, path) });
/**
 * Which method and path pairs the product admin service accepts, and the request it receives. The first matching route decides, and a route
 * that refuses answers `undefined`, which the dispatcher turns into 404: a refusal never falls through to a later route. The last two routes
 * are the general gate, a read pattern for GET and a write pattern for POST and PATCH.
 */
const admissions = [
    when<Admission>(({ path }) => path === '/cdk' || path.startsWith('/cdk/'), admission => {
        const { input, path } = admission;
        const read = cdkRead.test(path) && input.method === 'GET';
        const write = (path === '/cdk' && ['POST', 'PATCH'].includes(input.method)) || (input.method === 'POST' && cdkRevoke.test(path));
        return read || write ? withQuery(admission) : undefined;
    }),
    when<Admission>(({ input, path }) => input.method === 'POST' && path === '/security-audit-links', withoutQuery),
    when<Admission>(({ path }) => accountCreditGrantPath.test(path), admission => {
        const grant = accountCreditGrantPath.exec(admission.path)!;
        return admission.input.method === 'GET' && grant[2] ? withQuery(admission) : undefined;
    }),
    when<Admission>(({ input, path }) => input.method === 'POST' && input.path === path && creditOrderPath.test(path), withoutQuery),
    when<Admission>(({ input, path }) => path === '/invite-policy/records' && ['GET', 'POST'].includes(input.method), withQuery),
    when<Admission>(({ input, path }) => input.method === 'DELETE' && removableAccountPath.test(path), withQuery),
    when<Admission>(({ input, path }) => (input.method === 'GET' && !readPaths.test(path)) ||
        (input.method !== 'GET' && (!['POST', 'PATCH'].includes(input.method) || !writePaths.test(path))), () => undefined),
    when<Admission>(() => true, withQuery),
];
export function adminRequest(input: LegacyAdminRequest): AdminHandleRequest | undefined {
    const path = input.path.replace(/^\/admin\/v1\/product(?=\/|$)/, '').replace(/\/$/, '') || '/';
    return select(admissions, { input, path }) as AdminHandleRequest | undefined;
}
