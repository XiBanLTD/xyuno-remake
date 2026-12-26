import type express from 'express';
import { readFileSync, statSync } from 'node:fs';
import { sendEnvelopeFailure } from './internal-envelope.js';
import { serviceApiRules, validateServiceApiIds, type ServiceApiDirection, type ServiceApiMethod, type ServiceApiRule } from '../shared/service-apis.js';
/**
 * Test switch for local development, where the two servers talk directly and no communication node sits between them.
 * `XYUNO_DIRECT_API_AUTHORIZATION` names a JSON file such as
 * `{"client-to-business":{"allowed":["c2b.case.events"]},"business-to-client":{"allowed":[]}}`.
 * Unset: nothing changes. Set: the receiving server applies the same rule as the nodes (the most specific catalogued
 * API decides, anything else is refused). A direction missing from the file keeps its defaults; an unreadable or
 * invalid file refuses every API rather than allowing them. The connectivity probe is always answered.
 */
export const directAuthorizationVariable = 'XYUNO_DIRECT_API_AUTHORIZATION';
const probe = '/internal/v1/communication-check';
type Compiled = { allowed: boolean; methods: ReadonlySet<string>; pattern: RegExp; literals: number; order: number };
export function compileRules(rules: ServiceApiRule[]): Compiled[] {
    return rules.map((rule, order) => {
        const segments = rule.path.slice(1).split('/').map(segment => segment.startsWith(':') ? '[^/]+' : segment.replace(/[.~]/g, '\\$&'));
        return { allowed: rule.allowed, order, methods: new Set<string>(rule.methods), literals: segments.filter(segment => segment !== '[^/]+').length,
            pattern: new RegExp('^/' + segments.join('/') + '/?$') };
    }).sort((a, b) => b.literals - a.literals || a.order - b.order);
}
export function authorizedByRules(rules: Compiled[] | undefined, method: ServiceApiMethod | string, path: string) {
    if (!rules) return true;
    const wanted = method === 'HEAD' ? 'GET' : method;
    return rules.find(rule => rule.methods.has(wanted) && rule.pattern.test(path))?.allowed === true;
}
type Loaded = { version: string; directions: Partial<Record<ServiceApiDirection, Compiled[]>> } | 'invalid';
let cache: { file: string; loaded: Loaded } | undefined;
function load(file: string): Loaded {
    try {
        const stat = statSync(file);
        // Atomic snapshot replacement may preserve timestamp precision; inode identity still changes.
        const version = [stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs, stat.size].join(':');
        if (cache?.file === file && cache.loaded !== 'invalid' && cache.loaded.version === version) return cache.loaded;
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { allowed?: unknown }>;
        const directions: Partial<Record<ServiceApiDirection, Compiled[]>> = {};
        for (const [direction, value] of Object.entries(parsed)) {
            if (!value || typeof value !== 'object' || !validateServiceApiIds(direction, value.allowed)) return 'invalid';
            directions[direction as ServiceApiDirection] = compileRules(serviceApiRules(direction as ServiceApiDirection, value.allowed));
        }
        const loaded: Loaded = { version, directions };
        cache = { file, loaded };
        return loaded;
    } catch { return 'invalid'; }
}
/** Middleware for the server that receives requests of `direction`; it does nothing unless the switch is set. */
export function directAuthorization(direction: ServiceApiDirection): express.RequestHandler {
    return (req, res, next) => {
        const file = process.env[directAuthorizationVariable];
        if (!file) { next(); return; }
        const path = req.originalUrl.split('?')[0]!;
        if (path === probe) { next(); return; }
        const loaded = load(file);
        const rules = loaded === 'invalid' ? [] : loaded.directions[direction];
        if (authorizedByRules(rules, req.method, path)) { next(); return; }
        console.warn('api not authorized', direction, req.method, path.split('/').slice(0, 5).join('/'));
        sendEnvelopeFailure(res, 403, 'api_not_authorized', '该 API 未在服务间通信中授权。');
    };
}
