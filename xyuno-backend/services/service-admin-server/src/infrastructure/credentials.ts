import { createHash, timingSafeEqual } from 'node:crypto';
import type { ManagementCredentials, PublicResponseCleaner } from '../ports/bootstrap.js';
export class RootAndDigestCredentials implements ManagementCredentials {
    private readonly rootAuthorization: Buffer;
    constructor(rootToken: string) { if (!rootToken)
        throw Error('Management root token is required'); this.rootAuthorization = Buffer.from('Bearer ' + rootToken); }
    matchesRootAuthorization(value: string) { const actual = Buffer.from(value); return actual.length === this.rootAuthorization.length && timingSafeEqual(actual, this.rootAuthorization); }
    digest(token: string) { return createHash('sha256').update(token, 'utf8').digest('hex'); }
}
const privateKeys = new Set(['app_key', 'license', 'license_key', 'signature', 'api_key', 'token', 'enterprise_app_key']);
export class LegacyResponseCleaner implements PublicResponseCleaner {
    constructor(private readonly secrets: readonly string[]) { }
    clean(value: unknown): unknown {
        if (Array.isArray(value))
            return value.map(item => this.clean(item));
        if (value !== null && typeof value === 'object')
            return Object.fromEntries(Object.entries(value).filter(([key]) => !privateKeys.has(key.toLowerCase())).map(([key, item]) => [key, this.clean(item)]));
        if (typeof value === 'string') {
            let result = value;
            for (const secret of this.secrets)
                if (secret)
                    result = result.replaceAll(secret, '[已隐藏]');
            return result;
        }
        return value;
    }
}
