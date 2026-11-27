import { legalDocuments } from '../business/legal/service.js';
import { requireValue } from './errors.js';
import { legacyResult } from './failures.js';

/** Public Client entry: requires neither a user session nor administrator credentials. */
export function publicLegal(method: string, path: string, configuredVersion?: string) {
    if (path !== '/api/v1/legal') return undefined;
    requireValue(method === 'GET', 'method_not_allowed', '读取协议需要 GET。', 405);
    return legacyResult(() => legalDocuments(configuredVersion));
}
