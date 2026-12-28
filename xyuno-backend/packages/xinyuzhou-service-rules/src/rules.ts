// Pure matching of catalogued API rules. Only type imports from the catalog: Node strips them, so this file also
// loads under plain `node` (type stripping) where a `./service-apis.js` runtime specifier would not resolve.
import type { ServiceApiMethod, ServiceApiRule } from './service-apis.js';
export type CompiledRule = { allowed: boolean; methods: ReadonlySet<string>; pattern: RegExp; literals: number; order: number };
export function compileRules(rules: ServiceApiRule[]): CompiledRule[] {
    return rules.map((rule, order) => {
        const segments = rule.path.slice(1).split('/').map(segment => segment.startsWith(':') ? '[^/]+' : segment.replace(/[.~]/g, '\\$&'));
        return { allowed: rule.allowed, order, methods: new Set<string>(rule.methods), literals: segments.filter(segment => segment !== '[^/]+').length,
            pattern: new RegExp('^/' + segments.join('/') + '/?$') };
    }).sort((a, b) => b.literals - a.literals || a.order - b.order);
}
export function authorizedByRules(rules: CompiledRule[] | undefined, method: ServiceApiMethod | string, path: string) {
    if (!rules) return true;
    const wanted = method === 'HEAD' ? 'GET' : method;
    return rules.find(rule => rule.methods.has(wanted) && rule.pattern.test(path))?.allowed === true;
}
