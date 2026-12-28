/** Entry ownership only. Original dispatchers retain method/path validation,
 * authorization, normalization and failure ordering within their own surface. */
import { promptIntegrationPath } from './prompt-integration.js';
const productPath = /^\/admin\/v1\/product(?:\/|$)/;
export type HttpRole = 'legacy' | 'client' | 'business-admin' | 'service-admin' | 'moderation';

export function ownsHttpPath(role: HttpRole, path: string): boolean {
    const client = path.startsWith('/api/v1/') || path === '/v1/models' || path === '/v1/chat/completions';
    if(promptIntegrationPath.test(path))return role==='business-admin';
    const admin = path.startsWith('/admin/v1/');
    // The moderation role serves only its dedicated internal listener; the public entry answers health probes and nothing else.
    if (role === 'moderation') return false;
    if (role === 'legacy') return client || admin;
    if (role === 'client') return client;
    // Registry dispatch splits/filter-empty path segments; preserve its existing
    // redundant slash aliases instead of narrowing valid historical requests.
    const first = admin ? path.slice('/admin/v1'.length).split('/').filter(Boolean)[0] : undefined;
    const technical = first === 'providers' || first === 'models' || first === 'procurement' || first === 'supplier-costs';
    if (role === 'service-admin') return admin && technical;
    return admin && (productPath.test(path) ||
        /^\/admin\/v1\/(capabilities|tasks|actions)(?:\/|$)/.test(path));
}

export function ownsWebSocketPath(role: HttpRole, path: string): boolean {
    if(path==='/admin/v1/product/tickets/events/ws') return role==='legacy' || role==='business-admin';
    return (role === 'legacy' || role === 'client') &&
        (path === '/api/v1/ws' || path === '/api/v1/social/ws');
}
