import { legalDocuments } from '../business/legal/service.js';
import { methodNotAllowed } from './errors.js';
import { legacyResult } from './failures.js';

/** Public Client entry: requires neither a user session nor administrator credentials. */
export function publicLegal(method: string, path: string, configuredVersion?: string) {
    if (path !== '/api/v1/legal') return undefined;
    if (method !== 'GET') methodNotAllowed(['GET'], '读取协议需要 GET。');
    return legacyResult(() => legalDocuments(configuredVersion));
}
