import {accountCreditGrantPath} from '../../business/product/account-credit-grant.js';
import type { AdminHandleRequest, AdminQuery } from '../../business/ports/product-operations-admin.js';
import { methodNotAllowed } from '../errors.js';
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
const readPaths = /^\/(?:(overview|reviews|publications|creators|reports|tickets|withdrawals|activities|catalog|accounts|participations|earnings|prices|purpose-prices|benefits|payment-offers|badges|notices|creator-revenue|prompt-bindings|guardrail-label-prompts|prompt-tests|billing|invite-policy|dashboard)(\/[^/]+){0,2}|data-statistics\/(overview|users|trends)|model-usage(?:\/summary)?|tickets\/[^/]+\/assets\/[^/]+)$/;
const cdkRead = /^\/cdk(?:\/export|\/[^/]+\/claims)?$/, cdkRevoke = /^\/cdk\/[^/]+\/revoke$/;
const creditOrderPath = /^\/internal\/v1\/credit-grant-orders\/(?:execute|receipt)$/;
/**
 * Q13/D3 (T16-2): the write methods each path accepts, first match wins. The methods follow the v1 front end, the v0 allow-list and the 1212
 * front end, which agree. Decision paths keep POST and PATCH because archived case commands may replay with the original method. A request
 * for one of these paths with another method is answered 405 with an Allow header before the business layer, so no idempotency record is written.
 */
const decisionMethods = ['POST', 'PATCH'] as const;
const writeMethods: readonly { path: RegExp; methods: readonly string[] }[] = [
    { path: /^\/(?:catalog|activities)$/, methods: ['POST'] },
    { path: /^\/(?:catalog|activities)\/[^/]+$/, methods: ['PATCH'] },
    { path: /^\/(?:prices|purpose-prices|benefits|payment-offers|invite-policy|invite-policy\/records)$/, methods: ['POST'] },
    { path: /^\/payment-reviews\/[^/]+\/conclusion$/, methods: ['POST'] },
    { path: /^\/(?:badges|notices|creator-revenue|prompt-bindings|guardrail-label-prompts|prompt-tests)$/, methods: ['POST'] },
    { path: /^\/notice-batches\/[^/]+\/decision$/, methods: ['POST'] },
    { path: /^\/creator-adjustments\/[^/]+\/decision$/, methods: ['POST'] },
    { path: /^\/dashboard\/push-weights$/, methods: ['POST'] },
    { path: /^\/dashboard\/settings$/, methods: ['PATCH'] },
    { path: /^\/publications\/[^/]+\/takedown$/, methods: ['POST'] },
    { path: /^\/earnings\/[^/]+\/settle$/, methods: ['POST'] },
    { path: /^\/tickets\/[^/]+\/(?:messages|ensure-review)$/, methods: ['POST'] },
    { path: /^\/(?:(?:reviews|creators|participations|withdrawals|tickets)\/[^/]+\/decision|reports\/[^/]+\/resolve)$/, methods: decisionMethods },
    { path: /^\/accounts\/batch-suspend$/, methods: ['POST'] },
    // Removal refuses the reserved account words; updating them is unchanged.
    { path: /^\/accounts\/(?:create|export)$/, methods: ['PATCH'] },
    { path: /^\/accounts\/[^/]+$/, methods: ['PATCH', 'DELETE'] },
];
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
 * are the general gate: a read pattern for GET, and for any other method the write table above (Q13/D3).
 */
const admissions = [
    when<Admission>(({ path }) => path === '/cdk' || path.startsWith('/cdk/'), admission => {
        const { input, path } = admission;
        const readable = cdkRead.test(path), writable = path === '/cdk' || cdkRevoke.test(path);
        if (input.method === 'GET' ? readable : writable && input.method === 'POST') return withQuery(admission);
        // Q13/D3: PATCH /cdk is no longer a create; a path that is a CDK read or write path answers 405 for the other methods.
        if (readable || writable) methodNotAllowed([...(readable ? ['GET'] : []), ...(writable ? ['POST'] : [])], '此接口不支持 ' + input.method + ' 请求。');
        return undefined;
    }),
    when<Admission>(({ path }) => path === '/security-audit-links', admission => {
        if (admission.input.method === 'POST') return withoutQuery(admission);
        return methodNotAllowed(['POST'], '此接口不支持 ' + admission.input.method + ' 请求。');
    }),
    when<Admission>(({ path }) => accountCreditGrantPath.test(path), admission => {
        const grant = accountCreditGrantPath.exec(admission.path)!;
        if (admission.input.method === 'GET' && grant[2]) return withQuery(admission);
        // Q13/D3 (T13-5): the receipt path of an operation answers 405 for other methods; the list path without an operation id stays 404.
        if (grant[2]) methodNotAllowed(['GET'], '此接口不支持 ' + admission.input.method + ' 请求。');
        return undefined;
    }),
    when<Admission>(({ input, path }) => input.method === 'POST' && input.path === path && creditOrderPath.test(path), withoutQuery),
    when<Admission>(({ input, path }) => path === '/invite-policy/records' && ['GET', 'POST'].includes(input.method), withQuery),
    when<Admission>(admission => {
        const { input, path } = admission;
        if (input.method === 'GET') return !readPaths.test(path);
        return !writeMethods.find(rule => rule.path.test(path))?.methods.includes(input.method);
    }, admission => {
        const { input, path } = admission;
        // Q13/D3 (T13-5): a path that is a read or write path answers 405 with the methods it accepts; only a path that is neither stays 404.
        const rule = writeMethods.find(item => item.path.test(path));
        const allow = [...(readPaths.test(path) ? ['GET'] : []), ...(rule?.methods ?? [])];
        if (allow.length) methodNotAllowed(allow, '此接口不支持 ' + input.method + ' 请求。');
        return undefined;
    }),
    when<Admission>(() => true, withQuery),
];
export function adminRequest(input: LegacyAdminRequest): AdminHandleRequest | undefined {
    const path = input.path.replace(/^\/admin\/v1\/product(?=\/|$)/, '').replace(/\/$/, '') || '/';
    return select(admissions, { input, path }) as AdminHandleRequest | undefined;
}
