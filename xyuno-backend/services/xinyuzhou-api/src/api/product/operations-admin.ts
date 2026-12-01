import {accountCreditGrantPath} from '../../business/product/account-credit-grant.js';
import type { AdminHandleRequest, AdminQuery } from '../../business/ports/product-operations-admin.js';
export interface LegacyAdminRequest extends Omit<AdminHandleRequest, 'query'> {
    url?: URL;
}
export function adminQuery(query: URLSearchParams): AdminQuery { const result: Record<string, string> = {}; for (const key of query.keys())
    result[key] = query.get(key)!; return result; }
export function adminSearch(query: AdminQuery): URLSearchParams { const result = new URLSearchParams(); for (const [key, value] of Object.entries(query))
    if (value !== null)
        result.set(key, value); return result; }
export function adminRequest(input: LegacyAdminRequest): AdminHandleRequest | undefined {
    const path = input.path.replace(/^\/admin\/v1\/product(?=\/|$)/, '').replace(/\/$/, '') || '/';
    const readPaths = /^\/(?:(overview|reviews|publications|creators|reports|tickets|withdrawals|activities|catalog|accounts|participations|earnings|prices|billing|invite-policy|dashboard)(\/[^/]+){0,2}|data-statistics\/(overview|users|trends)|model-usage(?:\/summary)?|tickets\/[^/]+\/assets\/[^/]+)$/;
    const writePaths = /^\/(publications\/[^/]+\/takedown|reviews\/[^/]+\/decision|creators\/[^/]+\/decision|reports\/[^/]+\/resolve|tickets\/[^/]+\/(?:messages|decision|ensure-review)|withdrawals\/[^/]+\/decision|participations\/[^/]+\/decision|earnings\/[^/]+\/settle|activities(?:\/[^/]+)?|catalog(?:\/[^/]+)?|cdk|prices|invite-policy|accounts\/[^/]+|dashboard\/(?:push-weights|settings))$/;
    if (input.method === 'POST' && path === '/security-audit-links') return { ...input, path, query: {} };
    const grant=accountCreditGrantPath.exec(path);
    if (grant) return input.method==='GET' && grant[2] ? {...input,path,query:adminQuery(input.url?.searchParams||new URLSearchParams())} : undefined;
    if(input.method==='POST' && input.path===path && /^\/internal\/v1\/credit-grant-orders\/(?:execute|receipt)$/.test(path)) return {...input,path,query:{}};
    if (path === '/invite-policy/records' && ['GET', 'POST'].includes(input.method))
        return { ...input, path, query: adminQuery(input.url?.searchParams || new URLSearchParams()) };
    if (input.method === 'DELETE' && /^\/accounts\/(?!batch-suspend$|create$|export$)[^/]+$/.test(path))
        return { ...input, path, query: adminQuery(input.url?.searchParams || new URLSearchParams()) };
    if ((input.method === 'GET' && !readPaths.test(path)) || (input.method !== 'GET' && (!['POST', 'PATCH'].includes(input.method) || !writePaths.test(path))))
        return undefined;
    return { ...input, path, query: adminQuery(input.url?.searchParams || new URLSearchParams()) };
}
