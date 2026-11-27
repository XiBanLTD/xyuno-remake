import { requireValue } from '../rules.js';
import { legalCatalog } from './catalog.js';

export const defaultWebappLegalVersion = legalCatalog.version;

/** Registration must never label an older published document with a configured newer version. */
export function legalDocuments(configuredVersion = defaultWebappLegalVersion) {
    requireValue(configuredVersion === legalCatalog.version, 'legal_unavailable',
        '当前版本的协议暂不可用，请稍后重试。', 'unavailable');
    return legalCatalog;
}
